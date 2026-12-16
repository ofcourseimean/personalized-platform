package com.yiyu.mobile;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.*;
import android.speech.*;
import java.util.ArrayList;
import org.json.JSONObject;

/** Explicit, foreground only. No remote recognizer fallback or ambient transcript history. */
final class LocalGreeting implements RecognitionListener {
    private final MainActivity host;
    private final RoseStage stage;
    private final Handler main = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private boolean pending, granted;
    LocalGreeting(MainActivity host,RoseStage stage) { this.host=host; this.stage=stage; }
    private void message(String note) {
        try { stage.emit("yiyu-wake",new JSONObject().put("active",recognizer!=null || pending).put("note",note)); }
        catch (org.json.JSONException ignored) { }
    }
    void pause() { if (!pending) stop("已离开页面，停止等待。"); }
    void permission(boolean accepted) {
        if (!pending) return;
        if (!accepted) stop("未授权麦克风。");
        else { granted=true; resume(); }
    }
    void resume() { if (pending && granted && stage.available()) start(); }
    void start() {
        stop("");
        if (!stage.available() || VoiceService.running()) return;
        if (!VoiceBackend.configured(host)) { message("请先配置手机语音服务。"); return; }
        try {
            if (Build.VERSION.SDK_INT<31 || !SpeechRecognizer.isOnDeviceRecognitionAvailable(host)) {
                message("本机没有离线识别服务。请点小鱼的麦克风说话。"); return;
            }
            if (host.checkSelfPermission(Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED) {
                pending=true;
                host.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},204);
                return;
            }
            recognizer=SpeechRecognizer.createOnDeviceSpeechRecognizer(host);
            recognizer.setRecognitionListener(this);
            message("正在本机等待「小鱼」或「早上好」，一分钟后停止。");
            main.postDelayed(()->stop("已结束等待。"),60000);
            listen();
        } catch (RuntimeException error) { stop("无法使用本地识别，请直接点麦克风。"); }
    }
    void stop(String note) {
        boolean running=recognizer!=null || pending;
        pending=granted=false;
        main.removeCallbacksAndMessages(null);
        SpeechRecognizer prior=recognizer;
        recognizer=null;
        if (prior!=null) { prior.cancel(); prior.destroy(); }
        if (running) message(note);
    }
    private void listen() {
        if (recognizer==null || !stage.available()) return;
        try {
            recognizer.startListening(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE,"zh-CN").putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE,true));
        } catch (RuntimeException error) { stop("本地识别未接通。"); }
    }
    @Override public void onResults(Bundle results) {
        if (recognizer==null || !stage.available()) return;
        ArrayList<String> items=results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        String text=items==null || items.isEmpty() ? "" : items.get(0).trim();
        String call=text.replaceAll("[，。、！？!?,.～~\\s]","");
        if (call.matches("(小鱼){1,2}|(小鱼)?早上好(呀|啊)?(小鱼)?")) {
            stop("已唤醒。");
            host.startGreeting(call);
        } else main.postDelayed(this::listen,400);
    }
    @Override public void onError(int code) {
        if (recognizer==null) return;
        if (code==SpeechRecognizer.ERROR_NO_MATCH || code==SpeechRecognizer.ERROR_SPEECH_TIMEOUT)
            main.postDelayed(this::listen,500);
        else stop("无法使用离线中文识别。请检查语言包，或直接点麦克风。");
    }
    @Override public void onReadyForSpeech(Bundle data) {}
    @Override public void onBeginningOfSpeech() {}
    @Override public void onRmsChanged(float value) {}
    @Override public void onBufferReceived(byte[] data) {}
    @Override public void onEndOfSpeech() {}
    @Override public void onPartialResults(Bundle data) {}
    @Override public void onEvent(int event,Bundle data) {}
}
