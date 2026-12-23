package com.yiyu.mobile;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import java.util.ArrayDeque;
import java.util.function.Consumer;

/** Opt-in local detector. No socket or online recognition while the assistant is speaking. */
final class VoiceInterrupt {
    private volatile boolean stopped;
    private AudioRecord recorder;
    synchronized void stop() {
        stopped = true;
        if (recorder != null) try { recorder.stop(); } catch (IllegalStateException ignored) {}
    }
    void monitor(Context context, Consumer<byte[]> interrupt) {
        if (stopped || !AcousticEchoCanceler.isAvailable()
            || context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return;
        AcousticEchoCanceler echo = null;
        try {
            int min = AudioRecord.getMinBufferSize(16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            if (min <= 0) return;
            synchronized (this) {
                if (stopped) return;
                recorder = new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, 16000, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT, Math.max(min, 3200));
                if (recorder.getState() != AudioRecord.STATE_INITIALIZED) return;
                echo = AcousticEchoCanceler.create(recorder.getAudioSessionId());
                if (echo == null || echo.setEnabled(true) != 0 || !echo.getEnabled()) return;
                recorder.startRecording();
            }
            ArrayDeque<byte[]> recent = new ArrayDeque<>();
            int sustained = 0, frames = 0;
            double floor = 300;
            while (!stopped) {
                byte[] data = new byte[640];
                if (recorder.read(data, 0, data.length) != data.length) return;
                recent.addLast(data);
                if (recent.size() > 22) recent.removeFirst();
                long sum = 0;
                for (int i = 0; i < data.length; i += 2) {
                    int sample = (data[i] & 255) | (data[i + 1] << 8);
                    sum += sample * sample;
                }
                double energy = Math.sqrt(sum / 320.0);
                if (++frames < 10 || energy < Math.max(1050, floor * 3.2)) {
                    floor = Math.max(120, .92 * floor + .08 * energy);
                    sustained = Math.max(0, sustained - 2);
                } else if (++sustained >= 12) {
                    byte[] prefix = new byte[recent.size() * data.length];
                    int offset = 0;
                    for (byte[] block : recent) {
                        System.arraycopy(block, 0, prefix, offset, block.length);
                        offset += block.length;
                    }
                    stop();
                    interrupt.accept(prefix);
                    return;
                }
            }
        } catch (RuntimeException ignored) {
            // Device does not offer duplex recording. The explicit interrupt remains available.
        } finally {
            stop();
            if (echo != null) echo.release();
            synchronized (this) { if (recorder != null) recorder.release(); recorder = null; }
        }
    }
}
