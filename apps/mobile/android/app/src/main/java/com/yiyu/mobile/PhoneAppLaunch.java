package com.yiyu.mobile;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.widget.Toast;
import com.yiyu.mobile.PhoneLaunchGate.Ticket;
import java.util.function.BiConsumer;

/** One remote open_app per scoped task. The background path never infers visibility from startActivity. */
final class PhoneAppLaunch {
    static final String TAP_NOTE = "请在手机上点一隅的「打开应用」通知，90 秒内有效。";
    private static final String ACTION = "com.yiyu.mobile.LINK_OPEN_APP.";
    private static final long TAP_MS = 90_000L;
    private static final long DIRECT_MS = 1_500L;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final PhoneLaunchGate<Request> GATE = new PhoneLaunchGate<>();

    private record Request(Context context, PhoneTaskApps.App app, BiConsumer<String, String> outcome) {}

    private PhoneAppLaunch() {}

    static void start(Context context, String key, String goal, BiConsumer<String, String> outcome) {
        PhoneTaskApps.App app = DeviceLinkActions.findApp(context, goal);
        if (app == null) {
            outcome.accept("failed", "未找到唯一可打开的手机应用。");
            return;
        }
        Request request = new Request(context.getApplicationContext(), app, outcome);
        if (MainActivity.foreground || !key.contains("/")) {
            submit(context, key, request);
            return;
        }
        Ticket<Request> attempt = GATE.issue(key, request, SystemClock.elapsedRealtime() + DIRECT_MS);
        if (attempt == null) return;
        // Android can silently decline a background launch. Only the private activity's
        // onResume may submit the actual target. A delayed resume loses its ticket.
        if (PetService.visibleForSensing() && Settings.canDrawOverlays(context)) {
            try {
                context.startActivity(intent(attempt));
                MAIN.postDelayed(() -> prompt(attempt), DIRECT_MS);
                return;
            } catch (RuntimeException denied) { /* Offer the user gesture below. */ }
        }
        prompt(attempt);
    }

    private static Intent intent(Ticket<Request> ticket) {
        return new Intent(ticket.value().context(), PhoneTaskActivity.class)
            .setAction(ACTION + ticket.nonce()).putExtra("linkTask", ticket.key())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_HISTORY);
    }

    static boolean handles(Intent intent) {
        return intent != null && intent.getAction() != null && intent.getAction().startsWith(ACTION);
    }

    static void resume(PhoneTaskActivity activity, Intent intent) {
        Ticket<Request> ticket = GATE.consume(intent.getStringExtra("linkTask"),
            intent.getAction().substring(ACTION.length()), SystemClock.elapsedRealtime());
        if (ticket == null) {
            Toast.makeText(activity, "此请求已失效，请查看联动记录。", Toast.LENGTH_SHORT).show();
            return;
        }
        dismiss(ticket);
        Request request = ticket.value();
        if (!allowed(ticket)) return;
        try {
            PhoneTaskApps.App current = DeviceLinkActions.findApp(activity, request.app().owner());
            if (current == null || !current.component.equals(request.app().component)) {
                request.outcome().accept("failed", "应用入口已变化，请重新发起。");
                return;
            }
            submit(activity, ticket.key(), request);
        } catch (RuntimeException unavailable) {
            request.outcome().accept("failed", "无法核对手机应用，请重新发起。");
        }
    }

    private static void submit(Context context, String key, Request request) {
        if (!LinkRemoteTasks.authorized(key)) {
            request.outcome().accept("cancelled", "请求已撤销或过期。");
        } else if (!PhoneRemoteTask.unlocked(context)) {
            request.outcome().accept("failed", "手机已熄屏或锁定。请解锁后重新发起。");
        } else if (PhoneTaskApps.open(context, request.app())) {
            request.outcome().accept("submitted", "已交给 Android 打开「" + request.app().label + "」，未核实是否显示。");
        } else {
            request.outcome().accept("failed", "系统未能打开应用，请在一隅前台重试。");
        }
    }

    private static boolean allowed(Ticket<Request> ticket) {
        Request request = ticket.value();
        if (LinkKeepAliveService.isEnabled(request.context()) && LinkRemoteTasks.authorized(ticket.key())) return true;
        request.outcome().accept("cancelled", "请求已失效或手机已关闭后台在线。");
        return false;
    }

    private static void prompt(Ticket<Request> attempt) {
        Ticket<Request> ticket = GATE.replace(attempt, SystemClock.elapsedRealtime() + TAP_MS);
        if (ticket == null) return;
        Request request = ticket.value();
        if (!allowed(ticket)) {
            GATE.remove(ticket);
            return;
        }
        if (!post(ticket)) {
            GATE.remove(ticket);
            request.outcome().accept("failed", "手机无法从后台打开应用或显示提醒。请回到一隅再发起。");
            return;
        }
        request.outcome().accept("waiting", TAP_NOTE);
        MAIN.postDelayed(() -> {
            if (!GATE.remove(ticket)) return;
            dismiss(ticket);
            request.outcome().accept("expired", "打开应用的通知已过期，请重新发起。");
        }, TAP_MS);
    }

    private static boolean post(Ticket<Request> ticket) {
        Context context = ticket.value().context();
        try {
            NotificationManager manager = LinkBackgroundClient.incomingNotifications(context);
            if (manager == null) return false;
            PendingIntent tap = PendingIntent.getActivity(context, 0, intent(ticket), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_ONE_SHOT);
            manager.notify(ticket.nonce(), 1, new Notification.Builder(context, LinkBackgroundClient.CHANNEL_INCOMING)
                .setSmallIcon(android.R.drawable.ic_menu_view).setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentTitle("一隅 · 打开应用").setContentText("点按打开「" + ticket.value().app().label + "」")
                .setContentIntent(tap).setTimeoutAfter(TAP_MS).setAutoCancel(true).build());
            return true;
        } catch (RuntimeException unavailable) { return false; }
    }

    private static void dismiss(Ticket<Request> ticket) {
        try {
            NotificationManager manager = ticket.value().context().getSystemService(NotificationManager.class);
            if (manager != null) manager.cancel(ticket.nonce(), 1);
        } catch (RuntimeException ignored) { /* An invalidated tap cannot launch anything. */ }
    }

    static void cancel(String key) {
        Ticket<Request> ticket = GATE.cancel(key);
        if (ticket != null) dismiss(ticket);
    }

    static void cancelAll() {
        MAIN.post(() -> {
            for (String key : GATE.keys()) {
                Ticket<Request> ticket = GATE.cancel(key);
                dismiss(ticket);
                ticket.value().outcome().accept("cancelled", "后台在线已停止或配对已失效。");
            }
        });
    }
}
