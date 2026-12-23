package com.yiyu.mobile;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.AudioManager;
import android.media.AudioFocusRequest;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** User-started bounded voice session. PCM/MP3 stay in RAM, never backups or the hub. */
public final class VoiceService extends Service {
    static final String STOP = "com.yiyu.mobile.STOP_VOICE";
    private static volatile VoiceService current;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final VoiceRecorder microphone = new VoiceRecorder();
    private final VoiceBackend backend = new VoiceBackend();
    private volatile boolean active;
    private String session;
    private MediaPlayer player;
    private MemoryAudio playback;
    private SpeechEnvelope envelope;
    private void sample(MediaPlayer source) {
        if (source!=player || !active || envelope==null) return;
        try {
            float value=envelope.at(source.getCurrentPosition());
            if (value>=0) RoseStage.mouth(session,value);
        } catch (IllegalStateException ignored) { return; }
        main.postDelayed(() -> sample(source),50);
    }
    private AudioFocusRequest focus;
    private volatile long turn;
    private VoiceEngines engines;
    private VoiceStreamPlayer streamPlayer;
    private VoiceInterrupt monitor;
    static void interrupt(String session) {
        VoiceService service = current;
        if (service == null) return;
        long round = service.turn;
        service.main.post(() -> service.interruptSpeech(session, round, new byte[0]));
    }
    private void interruptSpeech(String id, long round, byte[] prefix) {
        if (!valid(id) || round != turn || !answering || !"speaking".equals(VoiceEvents.phase)) return;
        releasePlayer();
        listen(prefix);
    }
    private void speaking(String id, long round) {
        VoiceEvents.emit("speaking", id, "", "");
        if (engines.interrupt && monitor == null) {
            VoiceInterrupt detector = new VoiceInterrupt();
            monitor = detector;
            new Thread(() -> detector.monitor(this, prefix ->
                main.post(() -> interruptSpeech(id, round, prefix))), "yiyu-local-interrupt").start();
        }
    }
    private boolean answering;
    private boolean observing;
    private final BroadcastReceiver screen = new BroadcastReceiver() { @Override public void onReceive(Context context, Intent intent) { if (active) end("锁屏后已结束语音。", false); } };
    static boolean running() { VoiceService service = current; return service != null && service.active; }
    static void reply(String id, String text) {
        VoiceService service = current;
        if (service != null) service.main.post(() -> service.answer(id, text));
    }
    static void reject(String id, String note) {
        VoiceService service = current;
        if (service != null) service.main.post(() -> { if (service.valid(id)) service.end(note, true); });
    }
    private boolean valid(String id) { return active && session != null && session.equals(id); }
    @Override public void onCreate() { super.onCreate(); current = this; }
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) { end("语音已结束。", false); return START_NOT_STICKY; }
        if (active) return START_NOT_STICKY;
        turn=0;
        answering=false;
        session = java.util.UUID.randomUUID().toString();
        final String started=session;
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED || !VoiceBackend.configured(this)) { end("请先授权麦克风并配置手机的ElevenLabs密钥与声音。", true); return START_NOT_STICKY; }
        try {
            NotificationManager manager = getSystemService(NotificationManager.class);
            manager.createNotificationChannel(new NotificationChannel("yiyu-voice", "小鱼语音会话", NotificationManager.IMPORTANCE_LOW));
            PendingIntent stop = PendingIntent.getService(this, 17, new Intent(this, VoiceService.class).setAction(STOP), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification notification = new Notification.Builder(this, "yiyu-voice").setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentTitle("小鱼 · 语音会话")
                .setContentText("音频用于ElevenLabs识别；轻点结束。锁屏后停止。").setOngoing(true).setContentIntent(stop).addAction(new Notification.Action.Builder(null, "结束语音", stop).build()).build();
            if (Build.VERSION.SDK_INT >= 30) startForeground(19, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE); else startForeground(19, notification);
            AudioManager audioManager = getSystemService(AudioManager.class);
            focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setOnAudioFocusChangeListener(change -> { if (valid(started) && change < 0) end("通话或其他音频接管后，语音已停止。", false); }, main).build();
            if (audioManager.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) { end("当前音频被占用，未开始采集。", true); return START_NOT_STICKY; }
            IntentFilter filter = new IntentFilter(Intent.ACTION_SCREEN_OFF);
            if (Build.VERSION.SDK_INT >= 33) registerReceiver(screen, filter, Context.RECEIVER_NOT_EXPORTED); else registerReceiver(screen, filter);
            observing = true;
            main.postDelayed(() -> { if (valid(started)) end("本次语音已达十分钟，请需要时重新开启。", false); }, 600_000);
            String first = intent == null ? null : intent.getStringExtra("greeting");
            if (!getSystemService(android.os.PowerManager.class).isInteractive()
                    || getSystemService(android.app.KeyguardManager.class).isKeyguardLocked()
                    || (first != null && !MainActivity.foreground)) {
                end("手机已锁定或已离开唤醒页。",false);
                return START_NOT_STICKY;
            }
            engines = new VoiceEngines(this);
            active = true;
            if (first != null) {
                VoiceEvents.emit("thinking",session,"",first);
                main.postDelayed(() -> { if (valid(started) && !answering && turn==0) end("唤醒后未收到回复。",true); },90000);
            } else listen();
        } catch (RuntimeException error) { end("系统未允许启动后台语音，请在一隅内重新开启。", true); }
        return START_NOT_STICKY;
    }
    private void listen() { listen(new byte[0]); }
    private void listen(byte[] initial) {
        if (!active) return;
        answering = false;
        final long round = ++turn;
        final String id = session;
        VoiceEvents.emit("thinking", id, "正在准备麦克风。", "");
        worker.execute(() -> {
            try {
                String transcript = microphone.recognize(this, engines, backend, () -> valid(id) && turn == round,
                    () -> publish(id, "listening", ""), () -> publish(id, "thinking", ""), initial);
                if (!valid(id) || turn != round) return;
                if (transcript == null) { main.post(() -> { if (valid(id)) end("安静了一分钟，语音已自动结束。", false); }); return; }
                if (transcript.length() > 3000) throw new IllegalArgumentException();
                if (transcript.isEmpty()) { main.post(() -> { if (valid(id)) listen(); }); return; }
                publish(id, "thinking", transcript);
                main.postDelayed(() -> { if (valid(id) && !answering && round == turn && "thinking".equals(VoiceEvents.phase)) end("这轮返回较慢，已停止采集；可查看对话后重试。", true); }, 90_000);
            } catch (Exception error) { main.post(() -> { if (valid(id)) end("语音没有接通，已停止采集。请检查麦克风、手机密钥和网络。", true); }); }
        });
    }
    private void publish(String id, String phase, String transcript) { main.post(() -> { if (valid(id)) VoiceEvents.emit(phase, id, "", transcript); }); }
    private void answer(String id, String text) {
        if (!valid(id) || answering || !"thinking".equals(VoiceEvents.phase)) return;
        if (text == null || text.trim().isEmpty() || text.length() > 4000) { end("这轮文字较长，请在对话里查看。", true); return; }
        answering = true;
        long round = turn;
        VoiceStreamPlayer stream = engines.dialogue() ? new VoiceStreamPlayer() : null;
        streamPlayer = stream;
        worker.execute(() -> {
            try {
                if (!valid(id)) return;
                if (stream != null) {
                    stream.play(this, engines, text, () -> main.post(() -> {
                        if (valid(id) && round == turn) speaking(id, round);
                    }), level -> {
                        if (valid(id) && round == turn && RoseStage.visible())
                            main.post(() -> { if (valid(id) && round == turn) RoseStage.mouth(id, level); });
                    });
                    main.post(() -> { if (valid(id) && round == turn) { releasePlayer(); listen(); } });
                    return;
                }
                byte[] audio = backend.speak(this, text);
                main.post(() -> {
                    if (!valid(id)) { java.util.Arrays.fill(audio, (byte)0); return; }
                    try {
                        player = new MediaPlayer();
                        player.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
                        if (RoseStage.visible()) {
                            envelope=new SpeechEnvelope(audio);
                            worker.execute(envelope);
                        }
                        playback = new MemoryAudio(audio); player.setDataSource(playback);
                        player.setOnPreparedListener(ready -> { if (ready==player && valid(id)) { ready.start(); speaking(id, round); sample(ready); } });
                        player.setOnCompletionListener(done -> { if (done==player && valid(id)) { releasePlayer(); listen(); } });
                        player.setOnErrorListener((broken, what, extra) -> { if (broken==player && valid(id)) end("朗读未能播放，已结束语音。", true); return true; });
                        player.prepareAsync();
                    } catch (Exception error) { java.util.Arrays.fill(audio, (byte)0); end("朗读没有准备好，已结束语音。", true); }
                });
            } catch (Exception error) { main.post(() -> { if (valid(id) && round == turn) end("朗读未接通，回复仍可在对话里查看。", true); }); }
        });
    }
    private void releasePlayer() {
        if (monitor != null) { monitor.stop(); monitor = null; }
        if (streamPlayer != null) { streamPlayer.stop(); streamPlayer = null; }
        if (envelope!=null) { envelope.stop(); envelope=null; }
        if (player != null) { try { player.stop(); } catch (IllegalStateException ignored) { } player.release(); player = null; } if (playback != null) { playback.close(); playback = null; } }
    private void releaseSession() {
        active = false; microphone.stop(); backend.cancel(); releasePlayer(); main.removeCallbacksAndMessages(null);
        if (observing) { unregisterReceiver(screen); observing=false; }
        abandonFocus();
    }
    private void end(String note, boolean error) {
        releaseSession();
        VoiceEvents.emit(error ? "error" : "idle", session == null ? "" : session, note, ""); stopSelf();
    }
    @Override public void onDestroy() {
        releaseSession();
        worker.shutdownNow();
        if (current == this) current = null;
        if (!"error".equals(VoiceEvents.phase)) VoiceEvents.emit("idle", session == null ? "" : session, "语音已结束。", "");
        stopForeground(STOP_FOREGROUND_REMOVE); super.onDestroy();
    }
    private void abandonFocus() { if (focus != null) { getSystemService(AudioManager.class).abandonAudioFocusRequest(focus); focus = null; } }
    @Override public IBinder onBind(Intent intent) { return null; }
}
