use std::ffi::c_int;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use rodio::buffer::SamplesBuffer;
use rodio::Source;
use souvlaki::{MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, PlatformConfig, SeekDirection};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL, CODEC_TYPE_OPUS};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;
use tokio::sync::broadcast;

use crate::db::Database;
use crate::error::{CoreError, CoreResult};
use crate::ports::{Player, PlayerOptions, PlayerState, QueueItem};

#[repr(C)]
struct OpusDecoderOpaque {
    _private: [u8; 0],
}

extern "C" {
    fn opus_decoder_create(fs: i32, channels: c_int, error: *mut c_int) -> *mut OpusDecoderOpaque;
    fn opus_decode_float(
        st: *mut OpusDecoderOpaque,
        data: *const u8,
        len: i32,
        pcm: *mut f32,
        frame_size: c_int,
        decode_fec: c_int,
    ) -> c_int;
    fn opus_decoder_destroy(st: *mut OpusDecoderOpaque);
}

struct SafeOpusDecoder {
    raw: *mut OpusDecoderOpaque,
    channels: usize,
}

// SAFETY: `OpusDecoderOpaque` is owned exclusively by `SafeOpusDecoder` and
// never aliased or accessed concurrently across threads.
unsafe impl Send for SafeOpusDecoder {}

impl SafeOpusDecoder {
    fn new(sample_rate: i32, channels: usize) -> CoreResult<Self> {
        let mut err: c_int = 0;
        let raw = unsafe { opus_decoder_create(sample_rate, channels as c_int, &mut err) };
        if raw.is_null() || err != 0 {
            return Err(CoreError::Playback(format!(
                "opus_decoder_create failed with code {err}"
            )));
        }
        Ok(Self { raw, channels })
    }

    fn decode_packet(&mut self, packet: &[u8]) -> CoreResult<Vec<f32>> {
        if packet.is_empty() {
            return Ok(Vec::new());
        }
        const MAX_FRAME_SAMPLES: usize = 5760;
        let mut pcm = vec![0.0f32; MAX_FRAME_SAMPLES * self.channels];
        let decoded = unsafe {
            opus_decode_float(
                self.raw,
                packet.as_ptr(),
                packet.len() as i32,
                pcm.as_mut_ptr(),
                MAX_FRAME_SAMPLES as c_int,
                0,
            )
        };
        if decoded < 0 {
            return Err(CoreError::Playback(format!(
                "opus_decode_float failed with code {decoded}"
            )));
        }
        pcm.truncate(decoded as usize * self.channels);
        Ok(pcm)
    }
}

impl Drop for SafeOpusDecoder {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            unsafe { opus_decoder_destroy(self.raw) };
        }
    }
}

#[derive(Debug, Clone)]
pub struct DecodedAudio {
    pub sample_rate: u32,
    pub channels: u16,
    pub samples: Vec<f32>,
}

impl DecodedAudio {
    pub fn into_rodio_source(self) -> SamplesBuffer<f32> {
        SamplesBuffer::new(self.channels, self.sample_rate, self.samples)
    }
}

enum AudioDecoder {
    Opus(SafeOpusDecoder),
    Symphonia(Box<dyn Decoder>),
}

/// Incremental `rodio::Source` backed by Symphonia's `FormatReader` + decoder
/// (or libopus for Opus streams). Only decodes one packet at a time into RAM
/// and uses native `FormatReader::seek` instead of buffering the whole track.
pub struct StreamingAudioSource {
    format: Box<dyn FormatReader>,
    track_id: u32,
    decoder: AudioDecoder,
    sample_rate: u32,
    channels: u16,
    current_frame: Vec<f32>,
    cursor: usize,
    total_duration: Option<Duration>,
    finished: bool,
}

impl StreamingAudioSource {
    pub fn open(path: &Path, seek_to: Option<Duration>) -> CoreResult<Self> {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let file = File::open(path)?;
        let mss = MediaSourceStream::new(Box::new(file), Default::default());

        let mut hint = Hint::new();
        if !ext.is_empty() {
            hint.with_extension(&ext);
        }

        let probed = symphonia::default::get_probe()
            .format(
                &hint,
                mss,
                &FormatOptions::default(),
                &MetadataOptions::default(),
            )
            .map_err(|e| CoreError::Playback(format!("Failed to probe audio: {e}")))?;

        let mut format = probed.format;
        let track = format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            .ok_or_else(|| CoreError::Playback("No audio track found".into()))?
            .clone();

        let track_id = track.id;
        let channels = track.codec_params.channels.map(|c| c.count()).unwrap_or(2);
        let is_opus = track.codec_params.codec == CODEC_TYPE_OPUS || ext == "opus";
        let sample_rate = if is_opus {
            48_000
        } else {
            track.codec_params.sample_rate.unwrap_or(48_000)
        };
        let total_duration = match (track.codec_params.n_frames, track.codec_params.time_base) {
            (Some(frames), Some(tb)) => {
                let t = tb.calc_time(frames);
                Some(Duration::new(t.seconds, (t.frac * 1_000_000_000.0) as u32))
            }
            _ => None,
        };

        if let Some(pos) = seek_to {
            let _ = format.seek(
                SeekMode::Accurate,
                SeekTo::Time {
                    time: Time::from(pos),
                    track_id: Some(track_id),
                },
            );
        }

        let decoder = if is_opus {
            AudioDecoder::Opus(SafeOpusDecoder::new(48_000, channels)?)
        } else {
            let dec = symphonia::default::get_codecs()
                .make(&track.codec_params, &DecoderOptions::default())
                .map_err(|e| CoreError::Playback(format!("Decoder init failed: {e}")))?;
            AudioDecoder::Symphonia(dec)
        };

        Ok(Self {
            format,
            track_id,
            decoder,
            sample_rate,
            channels: channels as u16,
            current_frame: Vec::new(),
            cursor: 0,
            total_duration,
            finished: false,
        })
    }

    pub fn seek(&mut self, pos: Duration) -> CoreResult<()> {
        self.format
            .seek(
                SeekMode::Accurate,
                SeekTo::Time {
                    time: Time::from(pos),
                    track_id: Some(self.track_id),
                },
            )
            .map_err(|e| CoreError::Playback(format!("Seek failed: {e}")))?;
        if let AudioDecoder::Symphonia(ref mut dec) = self.decoder {
            dec.reset();
        }
        self.current_frame.clear();
        self.cursor = 0;
        self.finished = false;
        Ok(())
    }

    #[cfg(test)]
    fn buffer_len(&self) -> usize {
        self.current_frame.len()
    }

    fn decode_next_packet(&mut self) -> bool {
        loop {
            match self.format.next_packet() {
                Ok(packet) => {
                    if packet.track_id() != self.track_id {
                        continue;
                    }
                    match &mut self.decoder {
                        AudioDecoder::Opus(dec) => match dec.decode_packet(packet.buf()) {
                            Ok(pcm) => {
                                if !pcm.is_empty() {
                                    self.current_frame = pcm;
                                    self.cursor = 0;
                                    return true;
                                }
                            }
                            Err(_) => {
                                self.finished = true;
                                return false;
                            }
                        },
                        AudioDecoder::Symphonia(dec) => {
                            if let Ok(decoded) = dec.decode(&packet) {
                                let mut buf = SampleBuffer::<f32>::new(
                                    decoded.capacity() as u64,
                                    *decoded.spec(),
                                );
                                buf.copy_interleaved_ref(decoded);
                                let samples = buf.samples();
                                if !samples.is_empty() {
                                    self.current_frame.clear();
                                    self.current_frame.extend_from_slice(samples);
                                    self.cursor = 0;
                                    return true;
                                }
                            }
                        }
                    }
                }
                Err(SymphoniaError::IoError(err))
                    if err.kind() == std::io::ErrorKind::UnexpectedEof =>
                {
                    self.finished = true;
                    return false;
                }
                Err(SymphoniaError::ResetRequired) => {
                    if let AudioDecoder::Symphonia(ref mut dec) = self.decoder {
                        dec.reset();
                    }
                    continue;
                }
                Err(_) => {
                    self.finished = true;
                    return false;
                }
            }
        }
    }
}

impl Iterator for StreamingAudioSource {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        while self.cursor >= self.current_frame.len() {
            if self.finished || !self.decode_next_packet() {
                return None;
            }
        }
        let sample = self.current_frame[self.cursor];
        self.cursor += 1;
        Some(sample)
    }
}

impl Source for StreamingAudioSource {
    fn current_frame_len(&self) -> Option<usize> {
        let remaining = self.current_frame.len().saturating_sub(self.cursor);
        (remaining > 0).then_some(remaining)
    }

    fn channels(&self) -> u16 {
        self.channels
    }

    fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    fn total_duration(&self) -> Option<Duration> {
        self.total_duration
    }
}

/// Decode `.opus` (via libopus) or `.m4a`/`.mp3`/`.flac`/`.wav` (via symphonia) starting from `seek_to`.
pub fn decode_audio_file(path: &Path, seek_to: Option<Duration>) -> CoreResult<DecodedAudio> {
    let source = StreamingAudioSource::open(path, seek_to)?;
    let sample_rate = source.sample_rate();
    let channels = source.channels();
    let samples: Vec<f32> = source.collect();
    Ok(DecodedAudio {
        sample_rate,
        channels,
        samples,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum MprisCommand {
    Play,
    Pause,
    Toggle,
    Next,
    Previous,
    Stop,
    SeekBy(f64),
    SetPosition(f64),
}

pub(crate) fn map_mpris_event(event: MediaControlEvent) -> Option<MprisCommand> {
    match event {
        MediaControlEvent::Play => Some(MprisCommand::Play),
        MediaControlEvent::Pause => Some(MprisCommand::Pause),
        MediaControlEvent::Toggle => Some(MprisCommand::Toggle),
        MediaControlEvent::Next => Some(MprisCommand::Next),
        MediaControlEvent::Previous => Some(MprisCommand::Previous),
        MediaControlEvent::Stop => Some(MprisCommand::Stop),
        MediaControlEvent::Seek(SeekDirection::Forward) => Some(MprisCommand::SeekBy(10.0)),
        MediaControlEvent::Seek(SeekDirection::Backward) => Some(MprisCommand::SeekBy(-10.0)),
        MediaControlEvent::SeekBy(SeekDirection::Forward, dur) => {
            Some(MprisCommand::SeekBy(dur.as_secs_f64()))
        }
        MediaControlEvent::SeekBy(SeekDirection::Backward, dur) => {
            Some(MprisCommand::SeekBy(-dur.as_secs_f64()))
        }
        MediaControlEvent::SetPosition(pos) => Some(MprisCommand::SetPosition(pos.0.as_secs_f64())),
        _ => None,
    }
}

enum AudioCmd {
    Play {
        path: PathBuf,
        seek_to: Option<Duration>,
        volume: f32,
        start_paused: bool,
    },
    Pause,
    Resume,
    SetVolume(f32),
    Stop,
    Mpris(MprisCommand),
}

fn apply_mpris_command(
    guard: &mut InnerPlayerState,
    cmd: MprisCommand,
) -> (Option<AudioCmd>, bool) {
    let follow_up = match cmd {
        MprisCommand::Play => mpris_play(guard),
        MprisCommand::Pause => mpris_pause(guard),
        MprisCommand::Toggle => {
            if guard.state.status == "playing" {
                mpris_pause(guard)
            } else {
                mpris_play(guard)
            }
        }
        MprisCommand::Next => {
            if guard.queue.is_empty() {
                return (None, false);
            }
            let next_idx = match guard.state.queue_position {
                Some(i) if i + 1 < guard.queue.len() => Some(i + 1),
                _ if guard.state.options.repeat => Some(0),
                _ => None,
            };
            if let Some(ni) = next_idx {
                guard.state.status = "playing".to_string();
                DesktopAudioPlayer::apply_position(guard, Some(ni));
            } else {
                DesktopAudioPlayer::apply_position(guard, None);
            }
            current_track_audio_cmd(guard, None)
        }
        MprisCommand::Previous => {
            if guard.queue.is_empty() {
                return (None, false);
            }
            let prev_idx = match guard.state.queue_position {
                Some(i) if i > 0 => i - 1,
                _ => 0,
            };
            guard.state.status = "playing".to_string();
            DesktopAudioPlayer::apply_position(guard, Some(prev_idx));
            current_track_audio_cmd(guard, None)
        }
        MprisCommand::Stop => {
            guard.state.status = "stopped".to_string();
            guard.base_elapsed_sec = 0.0;
            guard.state.elapsed_sec = 0.0;
            guard.started_at = None;
            Some(AudioCmd::Stop)
        }
        MprisCommand::SeekBy(delta_sec) => {
            let current = DesktopAudioPlayer::current_elapsed(guard);
            let max_dur = guard.state.duration_sec.unwrap_or(f64::MAX);
            let target = (current + delta_sec).clamp(0.0, max_dur);
            guard.base_elapsed_sec = target;
            guard.state.elapsed_sec = target;
            guard.started_at = if guard.state.status == "playing" {
                Some(Instant::now())
            } else {
                None
            };
            current_track_audio_cmd(guard, Some(Duration::from_secs_f64(target)))
        }
        MprisCommand::SetPosition(seconds) => {
            let max_dur = guard.state.duration_sec.unwrap_or(f64::MAX);
            let clamped = seconds.clamp(0.0, max_dur);
            guard.base_elapsed_sec = clamped;
            guard.state.elapsed_sec = clamped;
            guard.started_at = if guard.state.status == "playing" {
                Some(Instant::now())
            } else {
                None
            };
            current_track_audio_cmd(guard, Some(Duration::from_secs_f64(clamped)))
        }
    };
    DesktopAudioPlayer::sync_mpris(guard);
    (follow_up, true)
}

fn mpris_play(guard: &mut InnerPlayerState) -> Option<AudioCmd> {
    if guard.queue.is_empty() {
        return None;
    }
    if guard.state.queue_position.is_none() {
        DesktopAudioPlayer::apply_position(guard, Some(0));
        guard.state.status = "playing".to_string();
        guard.started_at = Some(Instant::now());
        current_track_audio_cmd(guard, None)
    } else {
        guard.state.status = "playing".to_string();
        guard.started_at = Some(Instant::now());
        Some(AudioCmd::Resume)
    }
}

fn mpris_pause(guard: &mut InnerPlayerState) -> Option<AudioCmd> {
    if guard.state.status != "playing" {
        return None;
    }
    let elapsed = DesktopAudioPlayer::current_elapsed(guard);
    guard.base_elapsed_sec = elapsed;
    guard.started_at = None;
    guard.state.elapsed_sec = elapsed;
    guard.state.status = "paused".to_string();
    Some(AudioCmd::Pause)
}

fn current_track_audio_cmd(
    guard: &InnerPlayerState,
    seek_to: Option<Duration>,
) -> Option<AudioCmd> {
    if let Some(idx) = guard.state.queue_position {
        if let Some(item) = guard.queue.get(idx) {
            return Some(AudioCmd::Play {
                path: PathBuf::from(&item.path),
                seek_to,
                volume: f32::from(guard.state.volume) / 100.0,
                start_paused: guard.state.status != "playing",
            });
        }
    }
    Some(AudioCmd::Stop)
}

fn apply_audio_cmd(
    cmd: AudioCmd,
    stream: &mut Option<(rodio::OutputStream, rodio::OutputStreamHandle)>,
    sink: &mut Option<rodio::Sink>,
) {
    match cmd {
        AudioCmd::Play {
            path,
            seek_to,
            volume,
            start_paused,
        } => {
            if let Some(prev) = sink.take() {
                prev.stop();
            }
            let Ok(source) = StreamingAudioSource::open(&path, seek_to) else {
                return;
            };
            if stream.is_none() {
                if let Ok(pair) = rodio::OutputStream::try_default() {
                    *stream = Some(pair);
                }
            }
            let Some((_, ref handle)) = *stream else {
                return;
            };
            if let Ok(new_sink) = rodio::Sink::try_new(handle) {
                new_sink.set_volume(volume.clamp(0.0, 1.0));
                new_sink.append(source);
                if start_paused {
                    new_sink.pause();
                } else {
                    new_sink.play();
                }
                *sink = Some(new_sink);
            }
        }
        AudioCmd::Pause => {
            if let Some(ref s) = *sink {
                s.pause();
            }
        }
        AudioCmd::Resume => {
            if let Some(ref s) = *sink {
                s.play();
            }
        }
        AudioCmd::SetVolume(vol) => {
            if let Some(ref s) = *sink {
                s.set_volume(vol.clamp(0.0, 1.0));
            }
        }
        AudioCmd::Stop => {
            if let Some(prev) = sink.take() {
                prev.stop();
            }
        }
        AudioCmd::Mpris(_) => {}
    }
}

fn spawn_audio_thread(
    inner: Arc<Mutex<InnerPlayerState>>,
    events_tx: broadcast::Sender<PlayerState>,
) -> mpsc::Sender<AudioCmd> {
    let (tx, rx) = mpsc::channel::<AudioCmd>();
    let _ = std::thread::Builder::new()
        .name("udeck-audio".to_string())
        .spawn(move || {
            let mut stream: Option<(rodio::OutputStream, rodio::OutputStreamHandle)> = None;
            let mut sink: Option<rodio::Sink> = None;

            loop {
                match rx.recv_timeout(Duration::from_millis(250)) {
                    Ok(AudioCmd::Mpris(mpris_cmd)) => {
                        let (follow_up, snapshot) = if let Ok(mut guard) = inner.lock() {
                            let (cmd, changed) = apply_mpris_command(&mut guard, mpris_cmd);
                            (cmd, changed.then(|| guard.state.clone()))
                        } else {
                            (None, None)
                        };
                        if let Some(st) = snapshot {
                            let _ = events_tx.send(st);
                        }
                        if let Some(cmd) = follow_up {
                            apply_audio_cmd(cmd, &mut stream, &mut sink);
                        }
                    }
                    Ok(cmd) => apply_audio_cmd(cmd, &mut stream, &mut sink),
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        let finished = sink.as_ref().is_some_and(|s| s.empty());
                        if !finished {
                            continue;
                        }
                        let mut next_play: Option<(PathBuf, f32)> = None;
                        let mut snapshot: Option<PlayerState> = None;
                        if let Ok(mut guard) = inner.lock() {
                            if guard.state.status == "playing" {
                                if let Some(pos) = guard.state.queue_position {
                                    if guard.state.options.single {
                                        DesktopAudioPlayer::apply_position(&mut guard, Some(pos));
                                    } else if guard.state.options.consume {
                                        if pos < guard.queue.len() {
                                            let removed_id = guard.queue.remove(pos).track_id;
                                            if let Some(ref mut orig) = guard.original_queue {
                                                orig.retain(|q| q.track_id != removed_id);
                                            }
                                            guard.state.queue_version += 1;
                                        }
                                        let next_idx = if guard.queue.is_empty() {
                                            None
                                        } else if pos < guard.queue.len() {
                                            Some(pos)
                                        } else if guard.state.options.repeat {
                                            Some(0)
                                        } else {
                                            None
                                        };
                                        DesktopAudioPlayer::apply_position(&mut guard, next_idx);
                                    } else {
                                        let next_idx = if pos + 1 < guard.queue.len() {
                                            Some(pos + 1)
                                        } else if guard.state.options.repeat && !guard.queue.is_empty() {
                                            Some(0)
                                        } else {
                                            None
                                        };
                                        DesktopAudioPlayer::apply_position(&mut guard, next_idx);
                                    }
                                    if let Some(idx) = guard.state.queue_position {
                                        if let Some(item) = guard.queue.get(idx) {
                                            next_play = Some((
                                                PathBuf::from(&item.path),
                                                f32::from(guard.state.volume) / 100.0,
                                            ));
                                        }
                                    }
                                    DesktopAudioPlayer::sync_mpris(&mut guard);
                                    snapshot = Some(guard.state.clone());
                                }
                            }
                        }
                        sink = None;
                        if let Some((path, volume)) = next_play {
                            if let Some((_, ref handle)) = stream {
                                if let Ok(source) = StreamingAudioSource::open(&path, None) {
                                    if let Ok(new_sink) = rodio::Sink::try_new(handle) {
                                        new_sink.set_volume(volume.clamp(0.0, 1.0));
                                        new_sink.append(source);
                                        new_sink.play();
                                        sink = Some(new_sink);
                                    }
                                }
                            }
                        }
                        if let Some(st) = snapshot {
                            let _ = events_tx.send(st);
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
        });
    tx
}

struct InnerPlayerState {
    queue: Vec<QueueItem>,
    original_queue: Option<Vec<QueueItem>>,
    state: PlayerState,
    mpris_enabled: bool,
    controls: Option<MediaControls>,
    started_at: Option<Instant>,
    base_elapsed_sec: f64,
}

pub struct DesktopAudioPlayer {
    db: Arc<Database>,
    inner: Arc<Mutex<InnerPlayerState>>,
    events_tx: broadcast::Sender<PlayerState>,
    audio_tx: mpsc::Sender<AudioCmd>,
}

fn create_media_controls(
    _hwnd: Option<*mut std::ffi::c_void>,
    _audio_tx: mpsc::Sender<AudioCmd>,
) -> Option<MediaControls> {
    #[cfg(target_os = "windows")]
    {
        // WinRT SMTC (`SystemMediaTransportControls`) is thread-affine to the STA UI thread;
        // calling it from Tokio worker threads causes COM access violations on Windows.
        None
    }
    #[cfg(not(target_os = "windows"))]
    {
        let mut controls = MediaControls::new(PlatformConfig {
            dbus_name: "udeck",
            display_name: "Udeck",
            hwnd: None,
        })
        .ok()?;
        let _ = controls.attach(move |event| {
            if let Some(cmd) = map_mpris_event(event) {
                let _ = _audio_tx.send(AudioCmd::Mpris(cmd));
            }
        });
        Some(controls)
    }
}

impl DesktopAudioPlayer {
    pub fn new(db: Arc<Database>, enable_mpris: bool) -> Self {
        let (events_tx, _) = broadcast::channel(64);
        let inner = Arc::new(Mutex::new(InnerPlayerState {
            queue: Vec::new(),
            original_queue: None,
            state: PlayerState {
                status: "stopped".to_string(),
                current_track_id: None,
                queue_position: None,
                elapsed_sec: 0.0,
                duration_sec: None,
                volume: 78,
                options: PlayerOptions {
                    random: false,
                    repeat: false,
                    single: false,
                    consume: false,
                },
                queue_version: 0,
                can_restore_order: false,
            },
            mpris_enabled: enable_mpris,
            controls: None,
            started_at: None,
            base_elapsed_sec: 0.0,
        }));
        let audio_tx = spawn_audio_thread(Arc::clone(&inner), events_tx.clone());
        if enable_mpris {
            if let Ok(mut guard) = inner.lock() {
                guard.controls = create_media_controls(None, audio_tx.clone());
                Self::sync_mpris(&mut guard);
            }
        }

        Self {
            db,
            inner,
            events_tx,
            audio_tx,
        }
    }

    pub fn move_queue_item(&self, from: usize, to: usize) -> CoreResult<Vec<QueueItem>> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
        if from < guard.queue.len() && to < guard.queue.len() && from != to {
            let item = guard.queue.remove(from);
            guard.queue.insert(to, item);
            if let Some(pos) = guard.state.queue_position {
                guard.state.queue_position = Some(if pos == from {
                    to
                } else if from < pos && pos <= to {
                    pos - 1
                } else if to <= pos && pos < from {
                    pos + 1
                } else {
                    pos
                });
            }
            guard.state.queue_version += 1;
        }
        Ok(guard.queue.clone())
    }

    pub fn remove_queue_item(&self, position: usize) -> CoreResult<Vec<QueueItem>> {
        let (queue, snapshot) = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
            if position < guard.queue.len() {
                let removed = guard.queue.remove(position);
                if let Some(ref mut orig) = guard.original_queue {
                    orig.retain(|q| q.track_id != removed.track_id);
                }
                if guard.queue.is_empty() {
                    guard.original_queue = None;
                    guard.state.can_restore_order = false;
                    Self::apply_position(&mut guard, None);
                    let _ = self.audio_tx.send(AudioCmd::Stop);
                } else if let Some(pos) = guard.state.queue_position {
                    if pos == position {
                        let next_pos = pos.min(guard.queue.len() - 1);
                        Self::apply_position(&mut guard, Some(next_pos));
                        self.dispatch_current_track(&guard, None);
                    } else if position < pos {
                        guard.state.queue_position = Some(pos - 1);
                    }
                }
                guard.state.queue_version += 1;
                Self::sync_mpris(&mut guard);
            }
            (guard.queue.clone(), guard.state.clone())
        };
        self.emit_state(&snapshot);
        Ok(queue)
    }

    pub fn subscribe(&self) -> broadcast::Receiver<PlayerState> {
        self.events_tx.subscribe()
    }

    pub fn attach_window_hwnd(&self, hwnd: Option<*mut std::ffi::c_void>) {
        if let Ok(mut guard) = self.inner.lock() {
            if guard.mpris_enabled && guard.controls.is_none() {
                guard.controls = create_media_controls(hwnd, self.audio_tx.clone());
                Self::sync_mpris(&mut guard);
            }
        }
    }

    pub fn set_mpris_publishing(&self, enabled: bool) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.mpris_enabled = enabled;
            if !enabled {
                guard.controls = None;
            } else if guard.controls.is_none() {
                guard.controls = create_media_controls(None, self.audio_tx.clone());
            }
            Self::sync_mpris(&mut guard);
        }
    }

    fn sync_mpris(guard: &mut InnerPlayerState) {
        if !guard.mpris_enabled {
            return;
        }
        let current = guard
            .state
            .queue_position
            .and_then(|idx| guard.queue.get(idx))
            .cloned();
        if let Some(controls) = guard.controls.as_mut() {
            if let Some(item) = current {
                let _ = controls.set_metadata(MediaMetadata {
                    title: Some(&item.title),
                    artist: Some(&item.artist),
                    ..Default::default()
                });
            }
            let pb = match guard.state.status.as_str() {
                "playing" => MediaPlayback::Playing { progress: None },
                "paused" => MediaPlayback::Paused { progress: None },
                _ => MediaPlayback::Stopped,
            };
            let _ = controls.set_playback(pb);
        }
    }

    fn resolve_queue_items(&self, track_ids: &[String]) -> CoreResult<Vec<QueueItem>> {
        let mut items = Vec::with_capacity(track_ids.len());
        for tid in track_ids {
            if let Some(t) = self.db.get_track(tid)? {
                items.push(QueueItem {
                    track_id: t.id,
                    path: t.path,
                    title: t.title,
                    artist: t.artist,
                    duration_sec: u32::try_from(t.duration_sec).ok(),
                });
            }
        }
        Ok(items)
    }

    fn apply_position(guard: &mut InnerPlayerState, idx: Option<usize>) {
        guard.state.queue_position = idx;
        guard.base_elapsed_sec = 0.0;
        guard.started_at = if guard.state.status == "playing" {
            Some(Instant::now())
        } else {
            None
        };
        if let Some(i) = idx {
            if let Some(item) = guard.queue.get(i) {
                guard.state.current_track_id = Some(item.track_id.clone());
                guard.state.duration_sec = item.duration_sec.map(f64::from);
                guard.state.elapsed_sec = 0.0;
                return;
            }
        }
        guard.state.current_track_id = None;
        guard.state.duration_sec = None;
        guard.state.elapsed_sec = 0.0;
        guard.state.status = "stopped".to_string();
        guard.started_at = None;
    }

    fn current_elapsed(guard: &InnerPlayerState) -> f64 {
        let live = if guard.state.status == "playing" {
            guard
                .started_at
                .map(|t| guard.base_elapsed_sec + t.elapsed().as_secs_f64())
                .unwrap_or(guard.base_elapsed_sec)
        } else {
            guard.base_elapsed_sec
        };
        if let Some(dur) = guard.state.duration_sec {
            live.min(dur)
        } else {
            live
        }
    }

    fn dispatch_current_track(&self, guard: &InnerPlayerState, seek_to: Option<Duration>) {
        if let Some(idx) = guard.state.queue_position {
            if let Some(item) = guard.queue.get(idx) {
                let _ = self.audio_tx.send(AudioCmd::Play {
                    path: PathBuf::from(&item.path),
                    seek_to,
                    volume: f32::from(guard.state.volume) / 100.0,
                    start_paused: guard.state.status != "playing",
                });
                return;
            }
        }
        let _ = self.audio_tx.send(AudioCmd::Stop);
    }

    fn emit_state(&self, state: &PlayerState) {
        let _ = self.events_tx.send(state.clone());
    }

    fn fisher_yates_shuffle(slice: &mut [QueueItem]) {
        let len = slice.len();
        if len <= 1 {
            return;
        }
        let before_ids: Vec<String> = slice.iter().map(|q| q.track_id.clone()).collect();
        let mut seed = (uuid::Uuid::new_v4().as_u128() as u64) ^ 0x9E37_79B9_7F4A_7C15;
        if seed == 0 {
            seed = 0x517c_c1b7_2722_0a95;
        }
        for i in (1..len).rev() {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            let j = (seed as usize) % (i + 1);
            slice.swap(i, j);
        }
        // Guarantee a visible permutation when at least 2 distinct items exist.
        if slice.iter().map(|q| q.track_id.as_str()).eq(before_ids.iter().map(String::as_str)) {
            slice.swap(0, 1);
        }
    }

    fn shuffle_remaining_in_place(guard: &mut InnerPlayerState) {
        if guard.queue.len() <= 1 {
            return;
        }
        if guard.original_queue.is_none() {
            guard.original_queue = Some(guard.queue.clone());
        }
        let current_id = guard.state.current_track_id.clone().or_else(|| {
            guard
                .state
                .queue_position
                .and_then(|pos| guard.queue.get(pos).map(|q| q.track_id.clone()))
        });
        let current_idx = current_id
            .as_deref()
            .and_then(|id| guard.queue.iter().position(|q| q.track_id == id))
            .or(guard.state.queue_position);

        if let Some(pos) = current_idx {
            if pos + 1 < guard.queue.len() {
                Self::fisher_yates_shuffle(&mut guard.queue[pos + 1..]);
                guard.state.queue_position = Some(pos);
            } else {
                // At the last item: shuffle all other items and place them after the current item.
                let current_item = guard.queue.remove(pos);
                Self::fisher_yates_shuffle(&mut guard.queue[..]);
                guard.queue.insert(0, current_item);
                guard.state.queue_position = Some(0);
            }
        } else {
            Self::fisher_yates_shuffle(&mut guard.queue[..]);
        }
        guard.state.can_restore_order = guard.original_queue.is_some();
        guard.state.queue_version += 1;
    }
}

#[async_trait]
impl Player for DesktopAudioPlayer {
    async fn state(&self) -> CoreResult<PlayerState> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
        guard.state.elapsed_sec = Self::current_elapsed(&guard);
        Ok(guard.state.clone())
    }

    async fn queue(&self) -> CoreResult<Vec<QueueItem>> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
        Ok(guard.queue.clone())
    }

    async fn play(&self, track_ids: Vec<String>, start_index: usize) -> CoreResult<PlayerState> {
        let items = self.resolve_queue_items(&track_ids)?;
        let snapshot = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
            guard.queue = items;
            guard.original_queue = None;
            guard.state.can_restore_order = false;
            guard.state.queue_version += 1;
            if guard.queue.is_empty() {
                Self::apply_position(&mut guard, None);
            } else {
                let idx = start_index.min(guard.queue.len() - 1);
                guard.state.status = "playing".to_string();
                Self::apply_position(&mut guard, Some(idx));
            }
            self.dispatch_current_track(&guard, None);
            Self::sync_mpris(&mut guard);
            guard.state.clone()
        };
        self.emit_state(&snapshot);
        Ok(snapshot)
    }

    async fn enqueue(&self, track_ids: Vec<String>) -> CoreResult<PlayerState> {
        let items = self.resolve_queue_items(&track_ids)?;
        let snapshot = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
            let was_empty = guard.queue.is_empty();
            let mut existing_ids: std::collections::HashSet<String> = guard
                .queue
                .iter()
                .map(|q| q.track_id.clone())
                .collect();
            for item in items {
                if existing_ids.insert(item.track_id.clone()) {
                    if let Some(ref mut orig) = guard.original_queue {
                        orig.push(item.clone());
                    }
                    guard.queue.push(item);
                }
            }
            if was_empty && !guard.queue.is_empty() {
                Self::apply_position(&mut guard, Some(0));
            }
            guard.state.queue_version += 1;
            guard.state.clone()
        };
        self.emit_state(&snapshot);
        Ok(snapshot)
    }

    async fn pause(&self) -> CoreResult<PlayerState> {
        let snapshot = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
            if guard.state.status == "playing" {
                let elapsed = Self::current_elapsed(&guard);
                guard.base_elapsed_sec = elapsed;
                guard.started_at = None;
                guard.state.elapsed_sec = elapsed;
                guard.state.status = "paused".to_string();
                let _ = self.audio_tx.send(AudioCmd::Pause);
                Self::sync_mpris(&mut guard);
            }
            guard.state.clone()
        };
        self.emit_state(&snapshot);
        Ok(snapshot)
    }

    async fn resume(&self) -> CoreResult<PlayerState> {
        let snapshot = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
            if !guard.queue.is_empty() {
                if guard.state.queue_position.is_none() {
                    Self::apply_position(&mut guard, Some(0));
                    guard.state.status = "playing".to_string();
                    guard.started_at = Some(Instant::now());
                    self.dispatch_current_track(&guard, None);
                } else {
                    guard.state.status = "playing".to_string();
                    guard.started_at = Some(Instant::now());
                    let _ = self.audio_tx.send(AudioCmd::Resume);
                }
                Self::sync_mpris(&mut guard);
            }
            guard.state.clone()
        };
        self.emit_state(&snapshot);
        Ok(snapshot)
    }

    async fn next(&self) -> CoreResult<PlayerState> {
        let snapshot = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
            if !guard.queue.is_empty() {
                let next_idx = match guard.state.queue_position {
                    Some(i) if i + 1 < guard.queue.len() => Some(i + 1),
                    _ if guard.state.options.repeat => Some(0),
                    _ => None,
                };
                if let Some(ni) = next_idx {
                    guard.state.status = "playing".to_string();
                    Self::apply_position(&mut guard, Some(ni));
                } else {
                    Self::apply_position(&mut guard, None);
                }
                self.dispatch_current_track(&guard, None);
                Self::sync_mpris(&mut guard);
            }
            guard.state.clone()
        };
        self.emit_state(&snapshot);
        Ok(snapshot)
    }

    async fn prev(&self) -> CoreResult<PlayerState> {
        let snapshot = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
            if !guard.queue.is_empty() {
                let prev_idx = match guard.state.queue_position {
                    Some(i) if i > 0 => i - 1,
                    _ => 0,
                };
                guard.state.status = "playing".to_string();
                Self::apply_position(&mut guard, Some(prev_idx));
                self.dispatch_current_track(&guard, None);
                Self::sync_mpris(&mut guard);
            }
            guard.state.clone()
        };
        self.emit_state(&snapshot);
        Ok(snapshot)
    }

    async fn seek(&self, seconds: f64) -> CoreResult<PlayerState> {
        let snapshot = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
            let max_dur = guard.state.duration_sec.unwrap_or(f64::MAX);
            let clamped = seconds.clamp(0.0, max_dur);
            guard.base_elapsed_sec = clamped;
            guard.started_at = if guard.state.status == "playing" {
                Some(Instant::now())
            } else {
                None
            };
            guard.state.elapsed_sec = clamped;
            self.dispatch_current_track(&guard, Some(Duration::from_secs_f64(clamped)));
            guard.state.clone()
        };
        self.emit_state(&snapshot);
        Ok(snapshot)
    }

    async fn set_volume(&self, volume: u8) -> CoreResult<PlayerState> {
        let snapshot = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
            guard.state.volume = volume.min(100);
            let _ = self
                .audio_tx
                .send(AudioCmd::SetVolume(f32::from(guard.state.volume) / 100.0));
            guard.state.clone()
        };
        self.emit_state(&snapshot);
        Ok(snapshot)
    }

    async fn set_options(&self, options: PlayerOptions) -> CoreResult<PlayerState> {
        let snapshot = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
            guard.state.options = options;
            if options.random {
                Self::shuffle_remaining_in_place(&mut guard);
            }
            guard.state.clone()
        };
        self.emit_state(&snapshot);
        Ok(snapshot)
    }

    async fn restore_queue_order(&self) -> CoreResult<PlayerState> {
        let snapshot = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
            if let Some(orig) = guard.original_queue.take() {
                let current_id = guard.state.current_track_id.clone().or_else(|| {
                    guard
                        .state
                        .queue_position
                        .and_then(|pos| guard.queue.get(pos).map(|q| q.track_id.clone()))
                });
                let live_ids: std::collections::HashSet<String> =
                    guard.queue.iter().map(|q| q.track_id.clone()).collect();
                guard.queue = orig
                    .into_iter()
                    .filter(|item| live_ids.contains(&item.track_id))
                    .collect();
                guard.state.queue_position = current_id
                    .as_deref()
                    .and_then(|id| guard.queue.iter().position(|q| q.track_id == id));
                guard.state.options.random = false;
                guard.state.can_restore_order = false;
                guard.state.queue_version += 1;
                Self::sync_mpris(&mut guard);
            }
            guard.state.clone()
        };
        self.emit_state(&snapshot);
        Ok(snapshot)
    }

    async fn remove_track(&self, track_id: &str) -> CoreResult<PlayerState> {
        let snapshot = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
            let current_pos = guard.state.queue_position;
            let removed_indices: Vec<usize> = guard
                .queue
                .iter()
                .enumerate()
                .filter(|(_, item)| item.track_id == track_id)
                .map(|(idx, _)| idx)
                .collect();

            if !removed_indices.is_empty() {
                guard.queue.retain(|item| item.track_id != track_id);
                if let Some(ref mut orig) = guard.original_queue {
                    orig.retain(|item| item.track_id != track_id);
                }
                if guard.queue.is_empty() {
                    guard.original_queue = None;
                    guard.state.can_restore_order = false;
                    Self::apply_position(&mut guard, None);
                } else if let Some(pos) = current_pos {
                    if removed_indices.contains(&pos) {
                        let new_pos = pos.min(guard.queue.len() - 1);
                        Self::apply_position(&mut guard, Some(new_pos));
                        self.dispatch_current_track(&guard, None);
                    } else {
                        let shifted = removed_indices.iter().filter(|&&i| i < pos).count();
                        guard.state.queue_position = Some(pos - shifted);
                    }
                }
                if guard.queue.is_empty() {
                    let _ = self.audio_tx.send(AudioCmd::Stop);
                }
                guard.state.queue_version += 1;
                Self::sync_mpris(&mut guard);
            }
            guard.state.clone()
        };
        self.emit_state(&snapshot);
        Ok(snapshot)
    }

    async fn clear_queue(&self) -> CoreResult<PlayerState> {
        let snapshot = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| CoreError::Playback("Player mutex poisoned".into()))?;
            guard.queue.clear();
            guard.original_queue = None;
            guard.state.can_restore_order = false;
            guard.state.queue_version += 1;
            Self::apply_position(&mut guard, None);
            let _ = self.audio_tx.send(AudioCmd::Stop);
            Self::sync_mpris(&mut guard);
            guard.state.clone()
        };
        self.emit_state(&snapshot);
        Ok(snapshot)
    }

    async fn notify_library_updated(&self) -> CoreResult<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::TrackRecord;
    use std::process::Command;

    fn seed_track(db: &Database, id: &str, title: &str) {
        db.upsert_track(&TrackRecord {
            id: id.into(),
            path: format!("/tmp/{id}.opus"),
            title: title.into(),
            artist: "Polyphia".into(),
            album: "RTYWD".into(),
            album_artist: "".into(),
            track_number: None,
            disc_number: None,
            year: None,
            genre: "".into(),
            labels: vec![],
            duration_sec: 180,
            bitrate_kbps: 160,
            codec: "opus".into(),
            file_size_bytes: 1000,
            has_cover: false,
            fingerprint: None,
            is_live: false,
            status: "present".into(),
            created_at: 1,
        })
        .expect("seed track");
    }

    #[tokio::test]
    async fn manages_queue_seek_and_removes_deleted_track() {
        let db = Arc::new(Database::open_in_memory().expect("db"));
        seed_track(&db, "t1", "ABC");
        seed_track(&db, "t2", "Playing God");

        let player = DesktopAudioPlayer::new(db, false);
        let st = player
            .play(vec!["t1".into(), "t2".into()], 0)
            .await
            .expect("play");
        assert_eq!(st.status, "playing");
        assert_eq!(st.current_track_id.as_deref(), Some("t1"));

        let st_seek = player.seek(42.0).await.expect("seek");
        assert_eq!(st_seek.elapsed_sec, 42.0);

        let st_removed = player.remove_track("t1").await.expect("remove t1");
        assert_eq!(st_removed.current_track_id.as_deref(), Some("t2"));
        assert_eq!(player.queue().await.unwrap().len(), 1);
    }

    #[test]
    fn decodes_opus_fixture_in_core() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("udeck_core_player_test.opus");
        let status = Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-c:a",
                "libopus",
                path.to_str().expect("utf8 path"),
            ])
            .status()
            .expect("ffmpeg");
        assert!(status.success());

        let decoded = decode_audio_file(&path, Some(Duration::from_millis(500)))
            .expect("decode opus");
        assert_eq!(decoded.sample_rate, 48_000);
        assert!(!decoded.samples.is_empty());
    }

    #[test]
    fn streams_audio_incrementally_and_seeks_natively() {
        let dir = tempfile::tempdir().expect("tempdir");
        let flac_path = dir.path().join("tone.flac");
        let opus_path = dir.path().join("tone.opus");

        let flac_status = Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=2",
                flac_path.to_str().expect("utf8"),
            ])
            .status()
            .expect("ffmpeg flac");
        assert!(flac_status.success());

        let opus_status = Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=2",
                "-c:a",
                "libopus",
                opus_path.to_str().expect("utf8"),
            ])
            .status()
            .expect("ffmpeg opus");
        assert!(opus_status.success());

        // 1. Symphonia (FLAC) streams packet-by-packet without buffering full PCM
        let mut flac_src = StreamingAudioSource::open(&flac_path, None).expect("open flac");
        assert_eq!(flac_src.buffer_len(), 0, "must not eagerly decode whole track");
        assert!(flac_src.next().is_some());
        let first_packet_buf = flac_src.buffer_len();
        assert!(
            first_packet_buf > 0 && first_packet_buf < 20_000,
            "expected bounded single-packet buffer, got {first_packet_buf}"
        );
        flac_src
            .seek(Duration::from_secs(1))
            .expect("native symphonia seek");
        assert_eq!(flac_src.buffer_len(), 0, "seek must discard stale buffer");
        let remaining_flac = flac_src.count();
        assert!(
            remaining_flac > 0 && remaining_flac < 60_000,
            "expected ~1s remaining after seek, got {remaining_flac} samples"
        );

        // 2. Opus streams packet-by-packet without buffering full PCM
        let mut opus_src = StreamingAudioSource::open(&opus_path, None).expect("open opus");
        assert_eq!(opus_src.buffer_len(), 0, "must not eagerly decode whole opus track");
        assert!(opus_src.next().is_some());
        let opus_buf = opus_src.buffer_len();
        assert!(
            opus_buf > 0 && opus_buf < 20_000,
            "expected bounded opus packet buffer, got {opus_buf}"
        );
        opus_src
            .seek(Duration::from_secs(1))
            .expect("native opus seek");
        let remaining_opus = opus_src.count();
        assert!(
            remaining_opus > 0 && remaining_opus < 60_000,
            "expected ~1s remaining after opus seek, got {remaining_opus} samples"
        );
    }

    #[test]
    fn maps_mpris_events_to_player_commands() {
        use souvlaki::MediaPosition;

        assert_eq!(map_mpris_event(MediaControlEvent::Play), Some(MprisCommand::Play));
        assert_eq!(map_mpris_event(MediaControlEvent::Pause), Some(MprisCommand::Pause));
        assert_eq!(map_mpris_event(MediaControlEvent::Toggle), Some(MprisCommand::Toggle));
        assert_eq!(map_mpris_event(MediaControlEvent::Next), Some(MprisCommand::Next));
        assert_eq!(
            map_mpris_event(MediaControlEvent::Previous),
            Some(MprisCommand::Previous)
        );
        assert_eq!(map_mpris_event(MediaControlEvent::Stop), Some(MprisCommand::Stop));
        assert_eq!(
            map_mpris_event(MediaControlEvent::Seek(SeekDirection::Forward)),
            Some(MprisCommand::SeekBy(10.0))
        );
        assert_eq!(
            map_mpris_event(MediaControlEvent::Seek(SeekDirection::Backward)),
            Some(MprisCommand::SeekBy(-10.0))
        );
        assert_eq!(
            map_mpris_event(MediaControlEvent::SeekBy(
                SeekDirection::Forward,
                Duration::from_secs(5)
            )),
            Some(MprisCommand::SeekBy(5.0))
        );
        assert_eq!(
            map_mpris_event(MediaControlEvent::SeekBy(
                SeekDirection::Backward,
                Duration::from_secs(7)
            )),
            Some(MprisCommand::SeekBy(-7.0))
        );
        assert_eq!(
            map_mpris_event(MediaControlEvent::SetPosition(MediaPosition(
                Duration::from_secs(42)
            ))),
            Some(MprisCommand::SetPosition(42.0))
        );
        assert_eq!(map_mpris_event(MediaControlEvent::Raise), None);
        assert_eq!(map_mpris_event(MediaControlEvent::Quit), None);
    }

    #[tokio::test]
    async fn applies_mpris_commands_to_player_state() {
        let db = Arc::new(Database::open_in_memory().expect("db"));
        seed_track(&db, "t1", "Track One");
        seed_track(&db, "t2", "Track Two");

        let player = DesktopAudioPlayer::new(db, false);
        player.play(vec!["t1".into(), "t2".into()], 0).await.expect("play");

        {
            let mut guard = player.inner.lock().expect("lock");
            apply_mpris_command(&mut guard, MprisCommand::Pause);
            assert_eq!(guard.state.status, "paused");

            apply_mpris_command(&mut guard, MprisCommand::Toggle);
            assert_eq!(guard.state.status, "playing");

            apply_mpris_command(&mut guard, MprisCommand::SeekBy(15.0));
            assert!(guard.state.elapsed_sec >= 15.0);

            apply_mpris_command(&mut guard, MprisCommand::SetPosition(60.0));
            assert_eq!(guard.state.elapsed_sec, 60.0);

            apply_mpris_command(&mut guard, MprisCommand::Next);
            assert_eq!(guard.state.current_track_id.as_deref(), Some("t2"));

            apply_mpris_command(&mut guard, MprisCommand::Previous);
            assert_eq!(guard.state.current_track_id.as_deref(), Some("t1"));

            apply_mpris_command(&mut guard, MprisCommand::Stop);
            assert_eq!(guard.state.status, "stopped");
            assert_eq!(guard.state.elapsed_sec, 0.0);
        }
    }

    #[tokio::test]
    async fn shuffle_reorders_only_remaining_tracks_and_restores_original_order() {
        let db = Arc::new(Database::open_in_memory().expect("db"));
        let ids: Vec<String> = (1..=10).map(|i| format!("t{i}")).collect();
        for id in &ids {
            seed_track(&db, id, &format!("Track {id}"));
        }

        let player = DesktopAudioPlayer::new(db, false);
        player.play(ids.clone(), 3).await.expect("play at index 3 (t4)");
        player.seek(25.0).await.expect("seek");

        // Enable shuffle: only items after current (indices 4..10) may change; 0..=3 stay put
        let st = player
            .set_options(PlayerOptions {
                random: true,
                repeat: false,
                single: false,
                consume: false,
            })
            .await
            .expect("enable random");
        assert_eq!(st.status, "playing");
        assert_eq!(st.current_track_id.as_deref(), Some("t4"));
        assert_eq!(st.queue_position, Some(3));
        assert!(st.elapsed_sec >= 25.0, "playback must not be interrupted");

        let shuffled_queue: Vec<String> = player
            .queue()
            .await
            .unwrap()
            .into_iter()
            .map(|q| q.track_id)
            .collect();
        assert_eq!(&shuffled_queue[..=3], &ids[..=3]);
        let mut after_sorted = shuffled_queue[4..].to_vec();
        let mut expected_after = ids[4..].to_vec();
        after_sorted.sort();
        expected_after.sort();
        assert_eq!(after_sorted, expected_after);
        assert_ne!(&shuffled_queue[4..], &ids[4..], "remaining tracks should be shuffled");

        // Restore original order while keeping current item playing
        let restored_st = player.restore_queue_order().await.expect("restore order");
        assert_eq!(restored_st.status, "playing");
        assert_eq!(restored_st.current_track_id.as_deref(), Some("t4"));
        assert_eq!(restored_st.queue_position, Some(3));
        let restored_queue: Vec<String> = player
            .queue()
            .await
            .unwrap()
            .into_iter()
            .map(|q| q.track_id)
            .collect();
        assert_eq!(restored_queue, ids);
    }

    #[tokio::test]
    async fn shuffle_at_last_item_places_shuffled_others_after_current() {
        let db = Arc::new(Database::open_in_memory().expect("db"));
        let ids: Vec<String> = (1..=8).map(|i| format!("t{i}")).collect();
        for id in &ids {
            seed_track(&db, id, &format!("Track {id}"));
        }

        let player = DesktopAudioPlayer::new(db, false);
        player.play(ids.clone(), 7).await.expect("play at last item (t8)");

        let st = player
            .set_options(PlayerOptions {
                random: true,
                repeat: false,
                single: false,
                consume: false,
            })
            .await
            .expect("shuffle at last");
        assert_eq!(st.current_track_id.as_deref(), Some("t8"));
        assert_eq!(st.queue_position, Some(0));

        let q: Vec<String> = player
            .queue()
            .await
            .unwrap()
            .into_iter()
            .map(|item| item.track_id)
            .collect();
        assert_eq!(q[0], "t8");
        let mut rest = q[1..].to_vec();
        let mut expected_rest = ids[..7].to_vec();
        rest.sort();
        expected_rest.sort();
        assert_eq!(rest, expected_rest);
    }

    #[tokio::test]
    async fn twenty_tracks_multiple_shuffles_and_next_plays_all_without_skip_or_repeat() {
        let db = Arc::new(Database::open_in_memory().expect("db"));
        let ids: Vec<String> = (1..=20).map(|i| format!("t{i:02}")).collect();
        for id in &ids {
            seed_track(&db, id, &format!("Track {id}"));
        }

        let player = DesktopAudioPlayer::new(db, false);
        player.play(ids.clone(), 0).await.expect("play 20 tracks");

        // Shuffle multiple times while advancing
        let mut played = vec![player.state().await.unwrap().current_track_id.unwrap()];
        for step in 0..19 {
            if step == 0 || step == 5 || step == 12 {
                player
                    .set_options(PlayerOptions {
                        random: true,
                        repeat: false,
                        single: false,
                        consume: false,
                    })
                    .await
                    .expect("reshuffle");
            }
            let st = player.next().await.expect("next");
            assert_eq!(st.status, "playing", "must not stop early at step {step}");
            played.push(st.current_track_id.expect("track id"));
        }

        // All 20 tracks played exactly once
        assert_eq!(played.len(), 20);
        let unique: std::collections::HashSet<&String> = played.iter().collect();
        assert_eq!(unique.len(), 20);

        // Next at the end without repeat stops cleanly
        let end_st = player.next().await.expect("next past end");
        assert_eq!(end_st.status, "stopped");
        assert_eq!(end_st.current_track_id, None);

        // With repeat active, next at the end wraps to index 0
        player.play(ids.clone(), 19).await.expect("play at end");
        player
            .set_options(PlayerOptions {
                random: true,
                repeat: true,
                single: false,
                consume: false,
            })
            .await
            .expect("repeat + random");
        let q = player.queue().await.unwrap();
        let last_pos = q.len() - 1;
        // Advance to end then wrap
        let mut cur = player.state().await.unwrap();
        while cur.queue_position != Some(last_pos) {
            cur = player.next().await.unwrap();
        }
        let wrapped = player.next().await.unwrap();
        assert_eq!(wrapped.status, "playing");
        assert_eq!(wrapped.queue_position, Some(0));
        assert_eq!(wrapped.current_track_id.as_deref(), Some(q[0].track_id.as_str()));
    }
}
