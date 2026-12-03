# Music bot (Termux)

## Install (once)
    pkg install python ffmpeg termux-api
    pip install -r requirements.txt
    termux-setup-storage        # also install the Termux:API app

## Use
    python music.py                    # asks for the title
    python music.py "creep radiohead"
    python music.py --llm "bohemian rapsody"   # needs llama-server running

## Optional local model
    llama-server -m qwen2.5-1.5b-instruct-q4_k_m.gguf --port 8080

## Update yt-dlp when downloads break
    pip install -U yt-dlp

Files go to ~/storage/music (change with MUSIC_DIR). Personal use only.
	
