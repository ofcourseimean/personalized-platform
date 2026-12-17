package com.yiyu.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.BiConsumer;
import org.json.JSONObject;

/** Shared native inbox and encrypted receipt outbox for foreground and background task delivery. */
final class LinkRemoteTasks {
    private static final String TAG = "YiyuLinkTasks";
    private static final long RETAIN_MS = 86_400_000L;
    private static final String INTERRUPTED = "手机进程在代办期间退出，现场待核对。";
    private static final String CANCELLED = "发起设备已停止手机代办。";
    private static final Object LOCK = new Object();
    private static final Map<String, Session> LIVE = new HashMap<>();
    private static final ScheduledExecutorService DELIVERY = Executors.newSingleThreadScheduledExecutor();
    private static ScheduledFuture<?> scheduled;

    private record Session(Context app, String space, String device, String sender, String task, long expires) {
        String prefix() { return space + "/" + device + "/"; }
        String key() { return prefix() + sender + "/" + task; }
    }

    private static final Map<String, BiConsumer<String, String>> LISTENERS = new HashMap<>();

    private LinkRemoteTasks() {}

    static boolean nativeAction(String action) {
        return "assist".equals(action) || "open_app".equals(action) || "open_url".equals(action);
    }

    private static boolean matchesId(String id) { return id != null && id.matches("[a-f0-9-]{36}"); }

    private static SharedPreferences journal(Context context) {
        return context.getSharedPreferences("yiyu_link_tasks_v1", Context.MODE_PRIVATE);
    }

    private static boolean terminal(String phase) {
        return !"received".equals(phase) && !"running".equals(phase) && !"waiting".equals(phase);
    }

    private static Session session(Context context, JSONObject config, String task, String sender, long expires) {
        if (config == null || !matchesId(task) || !matchesId(sender) || expires <= System.currentTimeMillis()) return null;
        String device = config.optString("device");
        String space = config.optString("space");
        if (!matchesId(space) || !matchesId(device) || device.equals(sender) || LinkBackgroundClient.peerKey(context, config, sender).isEmpty()) return null;
        return new Session(context.getApplicationContext(), space, device, sender, task, expires);
    }

    static boolean accept(Context context, String task, String sender, long expires, String action, String goal,
                          boolean confirmed, BiConsumer<String, String> listener) {
        if (!nativeAction(action) || goal == null || goal.trim().isEmpty() || goal.length() > 2_000 || goal.indexOf('\0') >= 0) return false;
        JSONObject config = LinkBackgroundClient.readConfig(context);
        Session session = session(context, config, task, sender, expires);
        if (session == null) return false;
        boolean dispatch = false;
        String existingPhase = "";
        synchronized (LOCK) {
            try {
                JSONObject old = read(session);
                if (old != null) {
                    existingPhase = old.optString("phase");
                    if (!terminal(existingPhase) && !LIVE.containsKey(session.key())) {
                        write(session, config, "uncertain", INTERRUPTED);
                        existingPhase = "uncertain";
                    }
                } else {
                    write(session, config, "received", "");
                    LIVE.put(session.key(), session);
                    dispatch = true;
                }
                if (listener != null && !terminal(dispatch ? "received" : existingPhase)) {
                    LISTENERS.put(session.key(), listener);
                }
            } catch (Exception unavailable) {
                Log.w(TAG, "Could not record task acceptance");
                return false;
            }
        }
        flushSoon(session.app());
        if (!dispatch) {
            if (listener != null) {
                String note = "uncertain".equals(existingPhase) ? INTERRUPTED
                    : "cancelled".equals(existingPhase) ? CANCELLED : "本机已有这项任务的回执。";
                listener.accept(existingPhase, note);
            }
            return true;
        }
        PhoneRemoteTask.start(context, session.key(), action, goal, confirmed,
            () -> begin(session), (phase, note) -> update(session, phase, note));
        return true;
    }

    private static boolean begin(Session session) {
        synchronized (LOCK) {
            JSONObject config = currentConfig(session);
            if (config == null || !LIVE.containsKey(session.key()) || session.expires() <= System.currentTimeMillis()) return false;
            return update(session, "running", "");
        }
    }

    static boolean cancel(Context context, String task, String sender, long expires) {
        JSONObject config = LinkBackgroundClient.readConfig(context);
        Session session = session(context, config, task, sender, expires);
        if (session == null) return false;
        synchronized (LOCK) {
            try {
                JSONObject old = read(session);
                if (old != null && terminal(old.optString("phase"))) return true;
                // Record the cancellation even if the request envelope has yet to arrive.
                write(session, config, "cancelled", CANCELLED);
                notifyListener(session, "cancelled", CANCELLED);
                LIVE.remove(session.key());
            } catch (Exception unavailable) {
                Log.w(TAG, "Could not record task cancellation");
                return false;
            }
        }
        new Handler(Looper.getMainLooper()).post(() -> {
            PhoneAppLaunch.cancel(session.key());
            PhoneTaskService service = PhoneTaskService.get();
            if (service != null) service.cancelRemote(session.key());
        });
        flushSoon(session.app());
        return true;
    }

    static boolean authorized(String key) {
        synchronized (LOCK) {
            Session session = LIVE.get(key);
            // Local tasks use a local identifier and do not carry a remote scope.
            return key == null || key.indexOf('/') == -1 || session != null
                && session.expires() > System.currentTimeMillis() && currentConfig(session) != null;
        }
    }

    private static JSONObject currentConfig(Session session) {
        JSONObject config = LinkBackgroundClient.readConfig(session.app());
        return config != null && session.device().equals(config.optString("device")) && session.space().equals(config.optString("space"))
            && !LinkBackgroundClient.peerKey(session.app(), config, session.sender()).isEmpty() ? config : null;
    }

    private static boolean update(Session session, String phase, String note) {
        synchronized (LOCK) {
            if (!LIVE.containsKey(session.key())) return false;
            JSONObject config = currentConfig(session);
            if (config == null) {
                LIVE.remove(session.key());
                notifyListener(session, "cancelled", "联动授权已失效。");
                return false;
            }
            try {
                JSONObject old = read(session);
                if (old == null || terminal(old.optString("phase"))) return false;
                if (phase.equals(old.optString("phase"))) return true;
                String peerNote = "waiting".equals(phase) && !PhoneAppLaunch.TAP_NOTE.equals(note)
                    ? "手机代办等待你在手机上继续或确认。" : note;
                write(session, config, phase, peerNote);
                if (terminal(phase)) LIVE.remove(session.key());
                notifyListener(session, phase, peerNote);
            } catch (Exception unavailable) {
                Log.w(TAG, "Could not record task outcome");
                LIVE.remove(session.key());
                notifyListener(session, "uncertain", "手机未能保存回执，现场待核对。");
                flushSoon(session.app());
                return false;
            }
        }
        flushSoon(session.app());
        return true;
    }

    private static void notifyListener(Session session, String phase, String note) {
        BiConsumer<String, String> listener = terminal(phase) ? LISTENERS.remove(session.key()) : LISTENERS.get(session.key());
        if (listener != null) listener.accept(phase, note);
    }

    private static JSONObject read(Session session) throws Exception {
        String value = journal(session.app()).getString(session.key(), null);
        return value == null ? null : new JSONObject(value);
    }

    private static void write(Session session, JSONObject config, String phase, String note) throws Exception {
        JSONObject row = new JSONObject().put("phase", phase).put("expires", session.expires());
        if (!"received".equals(phase)) {
            JSONObject payload = new JSONObject().put("type", "result").put("task", session.task()).put("phase", phase).put("answer", note);
            row.put("envelope", LinkBackgroundClient.sealPayload(session.app(), config, session.sender(), payload, RETAIN_MS));
        }
        if (!journal(session.app()).edit().putString(session.key(), row.toString()).commit()) {
            throw new IllegalStateException("task journal unavailable");
        }
    }

    static void flushSoon(Context context) {
        schedule(context.getApplicationContext(), 0);
    }

    private static void schedule(Context context, long delay) {
        synchronized (LOCK) {
            if (scheduled != null && !scheduled.isDone()) {
                if (delay > 0 || !scheduled.cancel(false)) return;
            }
            scheduled = DELIVERY.schedule(() -> {
                synchronized (LOCK) { scheduled = null; }
                try { flush(context); }
                catch (Exception unavailable) {
                    Log.w(TAG, "Task receipt deferred");
                    schedule(context, 5_000);
                }
            }, delay, TimeUnit.MILLISECONDS);
        }
    }

    private static void flush(Context context) throws Exception {
        JSONObject config = LinkBackgroundClient.readConfig(context);
        if (config == null) return;
        String space = config.getString("space");
        String device = config.getString("device");
        String prefix = space + "/" + device + "/";
        SharedPreferences journal = journal(context);
        for (String key : journal.getAll().keySet()) {
            JSONObject envelope;
            Session session;
            synchronized (LOCK) {
                String raw = journal.getString(key, null);
                if (raw == null) continue;
                JSONObject row = new JSONObject(raw);
                long expires = row.optLong("expires");
                if (expires + RETAIN_MS <= System.currentTimeMillis()) {
                    if (!LIVE.containsKey(key)) journal.edit().remove(key).apply();
                    continue;
                }
                if (!key.startsWith(prefix)) continue;
                if (!row.has("envelope") && terminal(row.optString("phase"))) continue;
                String[] fields = key.substring(prefix.length()).split("/", 2);
                if (fields.length != 2) continue;
                session = new Session(context, space, device, fields[0], fields[1], expires);
                if (currentConfig(session) == null) continue;
                if (!terminal(row.optString("phase")) && !LIVE.containsKey(key)) {
                    write(session, config, "uncertain", INTERRUPTED);
                    row = read(session);
                }
                envelope = row.optJSONObject("envelope");
            }
            if (envelope == null) continue;
            JSONObject current = currentConfig(session);
            if (current == null) continue;
            if (envelope.optLong("expires") > System.currentTimeMillis()) LinkBackgroundClient.sendEnvelope(current, envelope);
            synchronized (LOCK) {
                JSONObject latest = read(session);
                if (latest != null && envelope.toString().equals(latest.optString("envelope"))) {
                    latest.remove("envelope");
                    if (!journal.edit().putString(key, latest.toString()).commit()) {
                        throw new IllegalStateException("task receipt could not be acknowledged");
                    }
                }
            }
        }
    }
}
