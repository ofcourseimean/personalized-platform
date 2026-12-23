package com.yiyu.mobile;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.os.SystemClock;
import android.util.Base64;
import java.io.IOException;
import java.util.function.Consumer;

/** PCM is played on the voice worker, not on the WebSocket or main thread. */
final class VoiceStreamPlayer {
    private volatile boolean stopped;
    private volatile VoiceSocket connection;
    private AudioTrack playing;

    synchronized void stop() {
        stopped = true;
        if (connection != null) connection.close();
        if (playing != null) {
            try { playing.pause(); playing.flush(); } catch (IllegalStateException ignored) {}
        }
    }

    void play(Context context, VoiceEngines config, String text, Runnable started, Consumer<Float> level) throws Exception {
        if (stopped) return;
        int minimum = AudioTrack.getMinBufferSize(24000, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (minimum <= 0) throw new IOException();
        try (VoiceSocket session = new VoiceSocket(context, config, false)) {
            connection = session;
            if (stopped) return;
            AudioTrack track = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setAudioFormat(new AudioFormat.Builder().setSampleRate(24000).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                .setBufferSizeInBytes(Math.max(minimum, 4800)).setTransferMode(AudioTrack.MODE_STREAM).build();
            try {
                session.beginSpeech(text);
                int written = 0, tail = -1;
                while (!stopped) {
                    org.json.JSONObject frame = session.next(30000);
                    String chunk = frame.optString("audio", "");
                    if (!chunk.isEmpty()) {
                        byte[] pcm = Base64.decode(chunk, Base64.DEFAULT);
                        if (tail >= 0) {
                            byte[] joined = new byte[pcm.length + 1];
                            joined[0] = (byte)tail;
                            System.arraycopy(pcm, 0, joined, 1, pcm.length);
                            pcm = joined;
                        }
                        int length = pcm.length & ~1;
                        tail = length < pcm.length ? pcm[length] & 255 : -1;
                        for (int offset = 0; offset < length && !stopped;) {
                            if (written == 0) {
                                synchronized (this) {
                                    if (stopped) return;
                                    playing = track;
                                    track.play();
                                }
                                started.run();
                            }
                            int n = track.write(pcm, offset, Math.min(2400, length - offset), AudioTrack.WRITE_BLOCKING);
                            if (n <= 0 || (n & 1) != 0) throw new IOException();
                            long power = 0;
                            for (int i = offset; i < offset + n; i += 2) {
                                int sample = (pcm[i] & 255) | (pcm[i + 1] << 8);
                                power += sample * sample;
                            }
                            level.accept(Math.min(1f, (float)Math.sqrt(2.0 * power / n) / 5500));
                            offset += n;
                            written += n;
                        }
                    }
                    if (frame.optBoolean("is_final")) break;
                }
                if (written == 0 || tail >= 0) throw new IOException();
                long deadline = SystemClock.elapsedRealtime() + 5000;
                while (!stopped && track.getPlaybackHeadPosition() < written / 2) {
                    if (SystemClock.elapsedRealtime() > deadline) throw new IOException();
                    Thread.sleep(12);
                }
            } finally {
                synchronized (this) { playing = null; track.release(); }
                connection = null;
            }
        }
    }
}
