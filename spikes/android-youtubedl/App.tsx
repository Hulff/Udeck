import React, { useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  ScrollView,
  SafeAreaView,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as FileSystem from 'expo-file-system';
import {
  initAndUpdateYoutubeDL,
  downloadM4aWithTags,
  moveToSafTrash,
} from './modules/udeck-spike';

export default function App() {
  const [url, setUrl] = useState('https://www.youtube.com/watch?v=jNQXAC9IVRw');
  const [safUri, setSafUri] = useState<string | null>(null);
  const [logs, setLogs] = useState<string>('App ready. Tap buttons below to run spike actions.\n');

  const log = (msg: string) => {
    const timestamp = new Date().toISOString().split('T')[1].slice(0, 8);
    setLogs((prev) => `[${timestamp}] ${msg}\n` + prev);
  };

  const handleInitUpdate = async () => {
    try {
      log('Initializing yt-dlp & FFmpeg, checking updates...');
      const res = await initAndUpdateYoutubeDL();
      log(`Init/Update success: ${JSON.stringify(res, null, 2)}`);
    } catch (e: any) {
      log(`Init/Update error: ${e.message}`);
    }
  };

  const handlePickSaf = async () => {
    try {
      log('Requesting SAF directory permissions...');
      const permission = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
      if (permission.granted) {
        setSafUri(permission.directoryUri);
        log(`SAF Directory granted: ${permission.directoryUri}`);
      } else {
        log('SAF Directory permission denied.');
      }
    } catch (e: any) {
      log(`SAF Picker error: ${e.message}`);
    }
  };

  const handleDownload = async () => {
    try {
      const outputDir = (FileSystem.documentDirectory || '') + 'spike-audio';
      // Ensure dir exists using expo-file-system
      const dirInfo = await FileSystem.getInfoAsync(outputDir);
      if (!dirInfo.exists) {
        await FileSystem.makeDirectoryAsync(outputDir, { intermediates: true });
      }
      const nativeOutputDir = outputDir.replace(/^file:\/\//, '');
      log(`Downloading M4A to ${nativeOutputDir}...`);
      const res = await downloadM4aWithTags(url, nativeOutputDir);
      log(`Download finished: ${JSON.stringify(res, null, 2)}`);
    } catch (e: any) {
      log(`Download error: ${e.message}`);
    }
  };

  const handleMoveTrash = async () => {
    try {
      if (!safUri) {
        log('Please pick a SAF folder first!');
        return;
      }
      // Create a test file inside the granted SAF tree so DocumentsContract gets a real content:// URI
      const testFileName = `udeck_spike_test_${Date.now()}.txt`;
      const createdUri = await FileSystem.StorageAccessFramework.createFileAsync(
        safUri,
        testFileName,
        'text/plain'
      );
      await FileSystem.writeAsStringAsync(createdUri, 'Hello Udeck SAF Trash Spike');
      log(`Created SAF test file: ${createdUri}`);

      log('Moving test file to SAF .trash...');
      const res = await moveToSafTrash(safUri, createdUri);
      log(`Trash move result: ${JSON.stringify(res, null, 2)}`);
    } catch (e: any) {
      log(`Trash move error: ${e.message}`);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Udeck Android Spike</Text>
        <Text style={styles.headerSubtitle}>yt-dlp & SAF Trash Validation</Text>
      </View>

      <View style={styles.content}>
        <Text style={styles.label}>YouTube URL:</Text>
        <TextInput
          style={styles.input}
          value={url}
          onChangeText={setUrl}
          placeholder="Enter video URL"
          placeholderTextColor="#666"
        />

        <View style={styles.grid}>
          <TouchableOpacity style={styles.button} onPress={handleInitUpdate}>
            <Text style={styles.buttonText}>1. Init & Update yt-dlp</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.button} onPress={handlePickSaf}>
            <Text style={styles.buttonText}>2. Pick SAF Folder</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.button} onPress={handleDownload}>
            <Text style={styles.buttonText}>3. Download M4A + Tags</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.button} onPress={handleMoveTrash}>
            <Text style={styles.buttonText}>4. Move File to .trash</Text>
          </TouchableOpacity>
        </View>

        <Text style={styles.label}>Execution Logs:</Text>
        <ScrollView style={styles.logContainer}>
          <Text style={styles.logText}>{logs}</Text>
        </ScrollView>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0F1214',
  },
  header: {
    padding: 16,
    backgroundColor: '#181C20',
    borderBottomWidth: 1,
    borderBottomColor: '#262C33',
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#E8ECEF',
  },
  headerSubtitle: {
    fontSize: 12,
    color: '#3DD6B0',
    marginTop: 2,
  },
  content: {
    flex: 1,
    padding: 16,
  },
  label: {
    fontSize: 14,
    color: '#E8ECEF',
    marginBottom: 6,
    fontWeight: '600',
  },
  input: {
    backgroundColor: '#181C20',
    borderWidth: 1,
    borderColor: '#262C33',
    borderRadius: 8,
    color: '#E8ECEF',
    padding: 12,
    fontSize: 14,
    marginBottom: 16,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  button: {
    width: '48%',
    backgroundColor: '#181C20',
    borderWidth: 1,
    borderColor: '#3DD6B0',
    borderRadius: 8,
    padding: 12,
    alignItems: 'center',
    marginBottom: 12,
  },
  buttonText: {
    color: '#3DD6B0',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  logContainer: {
    flex: 1,
    backgroundColor: '#181C20',
    borderWidth: 1,
    borderColor: '#262C33',
    borderRadius: 8,
    padding: 12,
  },
  logText: {
    fontFamily: 'monospace',
    fontSize: 11,
    color: '#3DD6B0',
  },
});
