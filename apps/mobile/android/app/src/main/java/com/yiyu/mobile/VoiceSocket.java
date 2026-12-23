package com.yiyu.mobile;

import android.content.Context;
import android.util.Base64;
import java.io.IOException;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import org.json.JSONArray;
import org.json.JSONObject;

/** One connection per utterance. Never reconnect or resubmit audio on failure. */
final class VoiceSocket extends WebSocketListener implements AutoCloseable {
    private static final OkHttpClient CLIENT = new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .connectTimeout(10, TimeUnit.SECONDS).pingInterval(10, TimeUnit.SECONDS).build();
    private final ArrayBlockingQueue<String> frames = new ArrayBlockingQueue<>(256);
    private final WebSocket socket;
    private volatile boolean closed;
    private long total;
    private final String voice;
    VoiceSocket(Context context, VoiceEngines config, boolean listen) throws Exception {
        if (!ConfigModels.supportsVoice(config.voice, config.stt, config.tts)) throw new IOException();
        voice = config.voice;
        String path = listen
            ? "speech-to-text/realtime?audio_format=pcm_16000&language_code=zh&model_id=" + config.stt
                + ("scribe_v3_live".equals(config.stt) ? "&commit_strategy=turn_prediction&vad_silence_threshold_secs=1.8"
                    : "&commit_strategy=vad&vad_silence_threshold_secs=1.2")
            : "text-to-dialogue/stream-input?output_format=pcm_24000&model_id=" + config.tts;
        Request request = new Request.Builder().url("wss://api.elevenlabs.io/v1/" + path)
            .header("xi-api-key", SecretStore.read(context, SecretStore.VOICE)).build();
        socket = CLIENT.newWebSocket(request, this);
    }
    @Override public void onMessage(WebSocket ws, String frame) {
        total += frame.length();
        if (closed) return;
        if (frame.isEmpty() || frame.length() > 12_000_000 || total > 42_000_000 || !frames.offer(frame)) {
            frames.clear(); frames.offer(""); ws.cancel();
        }
    }
    @Override public void onFailure(WebSocket ws, Throwable error, Response response) { frames.offer(""); }
    @Override public void onClosing(WebSocket ws, int code, String reason) { frames.offer(""); ws.close(1000, null); }
    private void send(JSONObject frame) throws IOException {
        if (closed || !socket.send(frame.toString())) throw new IOException();
    }
    void beginSpeech(String text) throws Exception {
        send(new JSONObject().put("voices", new JSONArray().put(voice)));
        send(new JSONObject().put("inputs", new JSONArray().put(new JSONObject().put("voice_id", voice).put("text", text))));
        send(new JSONObject().put("close_socket", true));
    }
    void audio(byte[] pcm, boolean commit) throws Exception {
        send(new JSONObject().put("message_type", "input_audio_chunk")
            .put("audio_base_64", Base64.encodeToString(pcm, Base64.NO_WRAP))
            .put("sample_rate", 16000).put("commit", commit));
    }
    JSONObject next(long timeoutMillis) throws Exception {
        if (closed) throw new IOException();
        String raw = frames.poll(timeoutMillis, TimeUnit.MILLISECONDS);
        if (raw == null && timeoutMillis == 0) return null;
        if (raw == null || raw.isEmpty() || closed) throw new IOException();
        JSONObject frame = new JSONObject(raw);
        if (frame.has("error") || frame.optString("message_type").endsWith("error")) throw new IOException();
        return frame;
    }
    String transcript(boolean wait) throws Exception {
        long deadline = android.os.SystemClock.elapsedRealtime() + 12000;
        while (true) {
            long remaining = deadline - android.os.SystemClock.elapsedRealtime();
            if (remaining <= 0) throw new IOException();
            JSONObject frame = next(wait ? remaining : 0);
            if (frame == null) return null;
            if ("committed_transcript".equals(frame.optString("message_type"))) return frame.getString("text").trim();
        }
    }
    @Override public void close() {
        closed = true;
        frames.clear();
        frames.offer("");
        socket.cancel();
    }
}
