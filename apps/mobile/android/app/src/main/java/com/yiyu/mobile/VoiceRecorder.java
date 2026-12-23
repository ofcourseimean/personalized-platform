package com.yiyu.mobile;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import java.io.ByteArrayOutputStream;
import java.util.ArrayDeque;
import java.util.function.BooleanSupplier;

final class VoiceRecorder {
    private volatile AudioRecord recording;
    private volatile VoiceSocket stream;
    private String committed;
    String recognize(Context context, VoiceEngines config, VoiceBackend backend, BooleanSupplier active, Runnable acquired,
                     Runnable processing, byte[] initial) throws Exception {
        committed = null;
        try {
            byte[] wav = capture(context, config, active, acquired, initial);
            if (!active.getAsBoolean() || wav == null) return null;
            if (stream != null && committed != null) return committed;
            if (wav.length == 0) return "";
            processing.run();
            try { return backend.transcribe(context, wav); }
            finally { java.util.Arrays.fill(wav, (byte)0); }
        } finally {
            VoiceSocket current = stream;
            stream = null;
            if (current != null) current.close();
            committed = null;
        }
    }
    private final Object lifecycle = new Object();
    void stop() { VoiceSocket session = stream; if (session != null) session.close(); synchronized (lifecycle) { AudioRecord current = recording; if (current != null) try { current.stop(); } catch (IllegalStateException ignored) { } } }
    private byte[] capture(Context context, VoiceEngines config, BooleanSupplier active, Runnable acquired, byte[] initial) throws Exception {
        if (!active.getAsBoolean()) return null;
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) throw new SecurityException("microphone not granted");
        int minimum = AudioRecord.getMinBufferSize(16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (minimum <= 0) throw new Exception("microphone format unavailable");
        AudioRecord source = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(minimum, 3200));
        try {
            if (source.getState() != AudioRecord.STATE_INITIALIZED) throw new Exception("microphone initialization failed");
            synchronized (lifecycle) { if (!active.getAsBoolean()) return null; recording = source; source.startRecording(); }
            if (source.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) throw new Exception("microphone not recording");
            if (!active.getAsBoolean()) return null;
            acquired.run();
            VoiceGate gate = new VoiceGate(config.live(), initial.length > 0);
            ArrayDeque<byte[]> prefix = new ArrayDeque<>(); ByteArrayOutputStream utterance = new ByteArrayOutputStream();
            short[] samples = new short[320]; boolean speaking = initial.length > 0;
            if (speaking) utterance.write(initial);
            while (active.getAsBoolean() && !Thread.currentThread().isInterrupted()) {
                int count = 0;
                while (count < samples.length && active.getAsBoolean()) {
                    int read = source.read(samples, count, samples.length - count, AudioRecord.READ_BLOCKING);
                    if (read <= 0) throw new Exception("microphone read failed");
                    count += read;
                }
                if (!active.getAsBoolean()) return null;
                double energy = 0; byte[] bytes = new byte[count * 2];
                for (int i = 0; i < count; i++) { energy += (double)samples[i] * samples[i]; bytes[i * 2] = (byte)samples[i]; bytes[i * 2 + 1] = (byte)(samples[i] >> 8); }
                int state = gate.accept(Math.sqrt(energy / count));
                if (state == VoiceGate.START) { speaking = true; for (byte[] previous : prefix) utterance.write(previous); }
                if (speaking) utterance.write(bytes); else { prefix.addLast(bytes); while (prefix.size() > 12) prefix.removeFirst(); }
                if (state == VoiceGate.DISCARD) return new byte[0];
                if (speaking && config.live()) {
                    if (stream == null) stream = new VoiceSocket(context, config, true);
                    if (!active.getAsBoolean()) return null;
                    boolean finish = state == VoiceGate.END;
                    committed = stream.transcript(false);
                    if (committed != null) return new byte[0];
                    if (utterance.size() >= 3200 || finish) {
                        stream.audio(utterance.toByteArray(), finish);
                        utterance.reset();
                    }
                    if (finish) {
                        source.stop();
                        committed = stream.transcript(true);
                        return new byte[0];
                    }
                } else if (state == VoiceGate.END) return VoiceGate.wav(utterance.toByteArray());
                if (state == VoiceGate.IDLE_END) return null;
            }
            return null;
        } finally { synchronized (lifecycle) { if (recording == source) recording = null; try { source.stop(); } catch (IllegalStateException ignored) { } source.release(); } }
    }
}
