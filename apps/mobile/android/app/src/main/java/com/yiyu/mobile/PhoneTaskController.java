package com.yiyu.mobile;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BiConsumer;
import org.json.JSONObject;

final class PhoneTaskController {
    private static final long WINDOW_WAIT = 5_000, TURN_LIMIT = 180_000;
    private static final int ACTION_LIMIT = 24;
    private final PhoneTaskService service;
    private final PhoneTaskOverlay overlay;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService planner = Executors.newSingleThreadExecutor();
    private final List<PhoneTaskApps.App> apps;
    private final boolean localPreview;
    private final BiConsumer<String, String> outcome;
    private final String remoteKey;
    private final PhoneTaskMemory memory = new PhoneTaskMemory();
    private String goal, lastAction = "已打开用户指定的应用。";
    private int app, actions, retries, modelFailures;
    private long revision, requestId, windowDeadline, turnDeadline, appSwitchEarliestCheck;
    private PhoneTaskSnapshot snapshot;
    private PhoneTaskSnapshot.Control filledControl;
    private String filledValue = "";
    private ChatBackend.Request request;
    private boolean active, paused, switching, waitingForChange;

    PhoneTaskController(PhoneTaskService service, String goal, List<PhoneTaskApps.App> apps, boolean localPreview, String remoteKey, BiConsumer<String, String> outcome) {
        this.service = service; this.goal = goal; this.apps = new ArrayList<>(apps); this.localPreview = localPreview; this.outcome = outcome; this.remoteKey = remoteKey;
        overlay = new PhoneTaskOverlay(service);
    }
    boolean active() { return active; }

    boolean start(Context initiator) {
        if (apps.isEmpty() || apps.size() > 5 || goal.isEmpty() || !service.unlocked() || !overlay.show()) { planner.shutdownNow(); return false; }
        active = true;
        turnDeadline = SystemClock.elapsedRealtime() + TURN_LIMIT;
        main.postDelayed(() -> finish("expired", "已经达到本次代办时间上限，结果待核对。", false), TURN_LIMIT);
        if (!switchApp(initiator, 0)) { finish("failed", "没能打开所选 App。", true); return false; }
        return true;
    }

    private boolean switchApp(Context context, int next) {
        if (next < 0 || next >= apps.size() || !valid()) return false;
        if (!PhoneTaskApps.open(context, apps.get(next))) return false;
        app = next; snapshot = null; switching = true; waitingForChange = false;
        appSwitchEarliestCheck = SystemClock.elapsedRealtime() + 450;
        windowDeadline = SystemClock.elapsedRealtime() + WINDOW_WAIT;
        status("working", "正在打开「" + apps.get(app).label + "」");
        schedule(480);
        return true;
    }

    private final Runnable observe = this::observe;
    private final Runnable checkWindow = this::checkWindow;
    private void schedule(long delay) { main.removeCallbacks(observe); main.postDelayed(observe, delay); }
    void windowChanged() {
        if (!active || switching) return;
        main.removeCallbacks(checkWindow);
        main.postDelayed(checkWindow, 180);
    }
    private void checkWindow() {
        if (!valid() || switching) return;
        AccessibilityNodeInfo root = service.currentApplication(apps.get(app).owner());
        if (root != null) { root.recycle(); return; }
        overlay.preview(null);
        if (!paused) pause("前台离开了本轮 App。回到「" + apps.get(app).label + "」后可继续。", false);
    }

    private boolean valid() {
        if (!active) return false;
        if (!LinkRemoteTasks.authorized(remoteKey)) { stop("联动授权已结束，代办已停止。", true); return false; }
        if (!service.unlocked() || PhoneTaskService.get() != service) { stop("手机代办已停止。", true); return false; }
        if (SystemClock.elapsedRealtime() >= turnDeadline) { finish("expired", "已经达到本次代办时间上限，结果待核对。", false); return false; }
        return true;
    }

    private PhoneTaskSnapshot read() {
        AccessibilityNodeInfo root = service.currentApplication(apps.get(app).owner());
        if (root == null) return null;
        try { return PhoneTaskSnapshot.read(++revision, root); }
        catch (IllegalStateException | SecurityException error) { return null; }
        finally { root.recycle(); }
    }

    private void observe() {
        if (!valid() || paused || request != null) return;
        long now = SystemClock.elapsedRealtime();
        if (switching && now < appSwitchEarliestCheck) { schedule(appSwitchEarliestCheck - now); return; }
        PhoneTaskSnapshot next = read();
        if (next == null) {
            if ((switching || waitingForChange) && now < windowDeadline) { schedule(240); return; }
            pause("还没确认「" + apps.get(app).label + "」在前台。你可以打开它再继续。", false); return;
        }
        switching = false;
        if (next.sensitive) { pause("这一页包含受保护或登录控件。请自行处理，再点继续。", false); return; }
        if (!next.hasContent()) {
            if (now < windowDeadline && (snapshot == null || waitingForChange)) { schedule(240); return; }
            snapshot = next; pause("这一页没有可读控件。请在 App 内操作，再让我继续。", true); return;
        }
        boolean verifiedFill = waitingForChange && verifyFill(next);
        if (waitingForChange && !verifiedFill && snapshot != null && snapshot.key().equals(next.key())) {
            if (now < windowDeadline) { schedule(230); return; }
            pause("动作已发出，但还没看到界面变化。你可以核对现场，再决定是否继续。", true); return;
        }
        if (waitingForChange && !verifiedFill) lastAction = "界面在上一步后已变化，请按当前控件核对。";
        filledControl = null; filledValue = "";
        waitingForChange = false;
        snapshot = next;
        if (actions >= ACTION_LIMIT) { finish("uncertain", "本轮达到操作上限，当前结果还需核对。", false); return; }
        ask(next);
    }

    private boolean verifyFill(PhoneTaskSnapshot next) {
        if (filledControl == null || snapshot == null || next.window != snapshot.window) return false;
        AccessibilityNodeInfo root = service.currentApplication(next.owner);
        if (root == null) return false;
        try {
            if (root.getWindowId() != next.window) return false;
            AccessibilityNodeInfo node = PhoneTaskSnapshot.resolve(root, filledControl, next.owner);
            if (node == null) return false;
            try {
                if (!filledValue.equals(PhoneTaskSnapshot.value(node.getText()))) return false;
                lastAction = "已核对搜索或输入框中的文字，接下来检查任务目标是否达成。";
                return true;
            } finally { node.recycle(); }
        } catch (IllegalStateException | SecurityException error) { return false; }
        finally { root.recycle(); }
    }

    private void ask(PhoneTaskSnapshot observed) {
        status("working", "正在查看「" + apps.get(app).label + "」");
        final ChatBackend.Request call = new ChatBackend.Request();
        request = call;
        final long id = ++requestId;
        String currentGoal = goal, recent = lastAction;
        final JSONObject workingMemory;
        try { workingMemory = memory.view(); }
        catch (Exception unavailable) { pause("无法整理本次任务进度。请稍后继续。", false); return; }
        List<PhoneTaskApps.App> scope = new ArrayList<>(apps);
        int index = app;
        planner.execute(() -> {
            try {
                PhoneTaskPlanner.Choice answer = PhoneTaskPlanner.choose(service, currentGoal, scope, index, observed, recent, workingMemory, call);
                main.post(() -> {
                    if (requestId != id || !valid() || paused) return;
                    request = null;
                    modelFailures = 0;
                    handle(observed, answer);
                });
            } catch (Exception error) {
                main.post(() -> {
                    if (requestId != id || !valid() || paused) return;
                    request = null;
                    if (++modelFailures == 1) {
                        status("working", "将重新观察当前页面并再试一次。");
                        schedule(650);
                    } else pause("模型暂未给出可用的下一步。你可以继续重试，或在 App 里接手。", false);
                });
            }
        });
    }

    private void handle(PhoneTaskSnapshot observed, PhoneTaskPlanner.Choice answer) {
        PhoneTaskSnapshot current = read();
        if (current == null || current.sensitive) { pause("前台界面已变化，请核对当前 App 后继续。", false); return; }
        if (!current.key().equals(observed.key()) || answer.revision != observed.revision) {
            if (++retries > 3) pause("页面持续变化，等它稳定后再继续。", true);
            else schedule(130);
            return;
        }
        retries = 0;
        String appLabel = apps.get(app).label;
        if (!answer.evidence.isEmpty()) memory.remember(current, appLabel, answer.evidence);
        switch (answer.action) {
            case "finish":
                if (current.supportsEvidence(answer.evidence) || memory.hasQuote(answer.evidence)) {
                    String result = PhoneActionPolicy.outbound(answer.text, 400);
                    if (!result.isEmpty()) { finish("completed", result.contains(answer.evidence) ? result : "当前界面显示「" + answer.evidence + "」。", false); return; }
                }
                pause("暂时没有可核对的界面证据，请确认结果后再继续。", true); return;
            case "handoff":
                pause("这一步需要你在「" + apps.get(app).label + "」里接手。完成后可以继续。", true); return;
            case "switch":
                int next = answer.app - 1;
                if (next < 0 || next >= apps.size() || next == app) { pause("无法确认要切换的目标 App。", false); return; }
                String target = apps.get(next).label;
                if (memory.repeated(appLabel, current, "switch", target)) {
                    pause("同一现场已多次切换 App。请核对下一步后继续。", false);
                    return;
                }
                if (switchApp(service, next)) {
                    memory.record(appLabel, current, "switch", target);
                    actions++;
                } else pause("系统未能切换到目标 App。", false);
                return;
            default: prepareAction(observed, answer);
        }
    }

    private void prepareAction(PhoneTaskSnapshot observed, PhoneTaskPlanner.Choice answer) {
        boolean back = "back".equals(answer.action);
        PhoneTaskSnapshot.Control control = observed.byId(answer.target);
        if (!back && (control == null || !control.actions.contains(answer.action)
            || ("click".equals(answer.action) || "select".equals(answer.action) || "long_click".equals(answer.action)) && control.label.isEmpty())) {
            pause("当前界面没有可核对的操作目标，请在 App 内选择。", true); return;
        }
        String label = back ? "返回" : control.label;
        if (memory.repeated(apps.get(app).label, observed, answer.action, label)) {
            pause("这个页面上的同一步已重复尝试。请核对当前页面再继续。", true);
            return;
        }
        PhoneActionPolicy.Decision decision = PhoneActionPolicy.decide(answer.action, label, back ? "" : control.viewId,
            !back && control.editable, !back && control.checkable, answer.text, goal);
        if (decision == PhoneActionPolicy.Decision.HANDOFF) {
            pause("这一步需要你亲自操作。完成后可以继续。", true); return;
        }
        if (decision == PhoneActionPolicy.Decision.CONFIRM) {
            String name = label.isEmpty() ? "当前输入框" : label;
            paused = true;
            String description = "fill".equals(answer.action) ? "将「" + PhoneActionPolicy.outbound(answer.text, 96) + "」填入「" + name + "」" : "操作「" + name + "」";
            status("waiting", "「" + apps.get(app).label + "」" + description + "？");
            overlay.action("继续这步", () -> { paused = false; dispatch(observed, answer); });
            overlay.action("我来操作", () -> pause("你可以先操作，完成后继续。", true));
            overlay.action("停止", () -> stop("手机代办已停止。", true));
            return;
        }
        dispatch(observed, answer);
    }

    private void dispatch(PhoneTaskSnapshot observed, PhoneTaskPlanner.Choice answer) {
        if (!valid() || paused) return;
        PhoneTaskSnapshot current = read();
        if (current == null || current.sensitive || !current.key().equals(observed.key())) {
            pause("页面变了，这一步未执行。可以获取新控件后继续。", true); return;
        }
        AccessibilityNodeInfo root = service.currentApplication(apps.get(app).owner());
        if (root == null) { pause("前台界面已变化，这一步未执行。", false); return; }
        boolean sent = false;
        PhoneTaskSnapshot.Control control = observed.byId(answer.target);
        try {
            if (root.getWindowId() == observed.window && valid()) {
                if ("back".equals(answer.action)) sent = service.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK);
                else {
                    AccessibilityNodeInfo node = control == null ? null : PhoneTaskSnapshot.resolve(root, control, observed.owner);
                    if (node != null) try { sent = PhoneTaskSnapshot.perform(node, answer.action, answer.text); } finally { node.recycle(); }
                }
            }
        } catch (IllegalStateException | SecurityException ignored) { sent = false; }
        finally { root.recycle(); }
        if (!sent) { pause("系统没有确认这次操作，请核对页面后继续。", true); return; }
        memory.record(apps.get(app).label, observed, answer.action, control == null ? "返回" : control.label);
        actions++; snapshot = observed; waitingForChange = true;
        if ("fill".equals(answer.action)) { filledControl = observed.byId(answer.target); filledValue = answer.text; }
        windowDeadline = SystemClock.elapsedRealtime() + ("fill".equals(answer.action) ? 2_600 : WINDOW_WAIT);
        status("working", "正在核对这一步的结果");
        schedule(320);
    }

    private void pause(String message, boolean visual) {
        if (!valid()) return;
        waitingForChange = false; switching = false; paused = true;
        filledControl = null; filledValue = "";
        cancelRequest(); main.removeCallbacks(observe);
        overlay.preview(null); status("waiting", message);
        overlay.action("继续", () -> { if (!valid()) return; overlay.preview(null); paused = false; retries = 0; modelFailures = 0; schedule(160); });
        if (visual && localPreview && service.canPreview()) overlay.action("预览", () -> {
            if (!valid() || !paused) return;
            PhoneTaskSnapshot current = read();
            if (current == null || current.sensitive) return;
            service.preview(current.owner, current.window, image -> {
                if (!active || !paused || !service.unlocked()) { if (image != null) image.recycle(); return; }
                if (image != null) overlay.preview(image);
                else PhoneTaskStatus.publish("waiting", "系统未提供该页面的画面，请直接在原 App 操作。");
            });
        });
        overlay.action("停止", () -> stop("手机代办已停止。", true));
    }

    private void status(String phase, String text) {
        overlay.update(text);
        PhoneTaskStatus.publish(phase, text);
        if (outcome != null) outcome.accept("working".equals(phase) ? "running" : phase, text);
        if ("working".equals(phase)) {
            overlay.action("暂停", () -> pause("已暂停。你可以继续操作手机。", true));
            overlay.action("停止", () -> stop("手机代办已停止。", true));
        }
    }

    private void cancelRequest() {
        requestId++;
        if (request != null) { ChatBackend.Request activeRequest = request; request = null; activeRequest.cancel(); }
    }

    void stop(String reason, boolean hide) {
        if (!active) {
            if (hide) { overlay.hide(); service.clear(this); }
            return;
        }
        finish("cancelled", reason, hide);
    }

    private void finish(String phase, String reason, boolean hide) {
        if (!active) return;
        active = false; paused = true; snapshot = null; filledControl = null; filledValue = ""; goal = ""; apps.clear(); memory.clear();
        cancelRequest(); planner.shutdownNow(); main.removeCallbacksAndMessages(null);
        overlay.preview(null);
        PhoneTaskStatus.publish(phase, reason);
        if (outcome != null) outcome.accept(phase, reason);
        if (hide) { overlay.hide(); service.clear(this); return; }
        overlay.update(reason);
        overlay.action("关闭", () -> { overlay.hide(); service.clear(this); });
        main.postDelayed(() -> { overlay.hide(); service.clear(this); }, 60_000);
    }
}
