package com.yiyu.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

public final class PhoneTaskActivity extends Activity {
    private static final String GOAL = "goal";
    private static final String TURN = "turn";
    private static final int OPEN_DOCUMENT = 41;
    private final Set<String> chosen = new LinkedHashSet<>();
    private List<PhoneTaskApps.App> apps;
    private LinearLayout page;
    private EditText task;
    private TextView feedback;
    private Button picker, open, begin, authorization;
    private ChatService consentService;
    private CheckBox modelConsent, preview;
    private String turn;
    private boolean handedOff;

    static Intent intent(Context context, String goal) {
        return intent(context, goal, null);
    }

    static Intent intent(Context context, String goal, String turn) {
        Intent intent = new Intent(context, PhoneTaskActivity.class);
        if (goal != null && !goal.isEmpty()) intent.putExtra(GOAL, goal.substring(0, Math.min(goal.length(), 600)));
        if (turn != null) intent.putExtra(TURN, turn);
        return intent;
    }

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (PhoneAppLaunch.handles(getIntent())) {
            handedOff = true;
            return;
        }
        turn = getIntent().getStringExtra(TURN);
        PhoneTaskStatus.record(turn, "waiting", "请在手机代办页选定应用并确认。");
        apps = PhoneTaskApps.available(this);
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true); scroll.setBackgroundColor(0xfff6f1e7);
        if (Build.VERSION.SDK_INT >= 30) scroll.setOnApplyWindowInsetsListener((view, insets) -> {
            android.graphics.Insets inset = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            view.setPadding(inset.left, inset.top, inset.right, Math.max(inset.bottom, insets.getInsets(WindowInsets.Type.ime()).bottom));
            return WindowInsets.CONSUMED;
        });
        page = new LinearLayout(this); page.setOrientation(LinearLayout.VERTICAL); page.setPadding(dp(24), dp(24), dp(24), dp(20));
        scroll.addView(page); setContentView(scroll);
        label("手机代办", 25, 0xff3e4b3e);
        label("选择这次要用的应用，或从系统文件选择器直接打开文件。", 14, 0xff616858);
        picker = button("选择应用", this::chooseApps);
        open = button("打开所选应用", this::openApp);
        button("选择并打开文件", this::chooseDocument);
        if (BuildConfig.PRIVATE_PHONE_USE) addAgent();
        feedback = label(!BuildConfig.PRIVATE_PHONE_USE && getIntent().hasExtra(GOAL) ? "公开版可打开应用和文件。个人版支持应用内代办。" : "", 14, 0xff8a4c37); feedback.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        button("关闭", this::finish);
        if (saved != null) {
            ArrayList<String> selected = saved.getStringArrayList("selected");
            if (selected != null) chosen.addAll(selected);
        }
        refresh();
    }

    private void addAgent() {
        label("在应用内代办", 19, 0xff3e4b3e);
        task = new EditText(this); task.setHint("例如：在文件管理里找到课程 PDF，再用阅读器打开");
        task.setTextColor(0xff384437); task.setHintTextColor(0xff686b5e); task.setTextSize(16);
        task.setSaveEnabled(false);
        task.setSingleLine(false); task.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE); task.setMinLines(2);
        task.setFilters(new android.text.InputFilter[]{ new android.text.InputFilter.LengthFilter(600) });
        task.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        page.addView(task);
        String draft = getIntent().getStringExtra(GOAL);
        if (draft != null) {
            task.setText(draft);
            List<PhoneTaskApps.App> matches = DeviceLinkActions.matchTaskApps(this, draft);
            if (matches.size() <= 5) matches.forEach(app -> chosen.add(app.owner()));
        }
        consentService = ChatService.current(this);
        modelConsent = check("允许本轮向 " + consentService.label + " 发送必要的控件名称、可见文字和任务目标。常见私密标识会先遮盖。", false);
        if (Build.VERSION.SDK_INT >= 34) preview = check("需要我接手时，允许预览当前 App 画面（仅本机）", false);
        authorization = button("打开手机代办授权设置", this::openAuthorization);
        begin = button("开始代办", this::begin);
    }

    private void chooseApps() {
        if (apps.isEmpty()) { feedback.setText("当前没有可选的应用。"); return; }
        Set<String> draft = new LinkedHashSet<>(chosen);
        String[] labels = new String[apps.size()]; boolean[] checks = new boolean[apps.size()];
        for (int index = 0; index < apps.size(); index++) { labels[index] = apps.get(index).label; checks[index] = draft.contains(apps.get(index).owner()); }
        new AlertDialog.Builder(this).setTitle(BuildConfig.PRIVATE_PHONE_USE ? "按任务顺序选 App（最多 5 个）" : "选择要打开的 App")
            .setMultiChoiceItems(labels, checks, (dialog, which, checked) -> {
                String owner = apps.get(which).owner();
                if (!checked) draft.remove(owner);
                else if (!BuildConfig.PRIVATE_PHONE_USE) { draft.clear(); draft.add(owner); for (int index = 0; index < apps.size(); index++) ((AlertDialog) dialog).getListView().setItemChecked(index, index == which); }
                else if (draft.size() < 5) draft.add(owner);
                else { ((AlertDialog) dialog).getListView().setItemChecked(which, false); android.widget.Toast.makeText(this, "每轮最多选 5 个 App", android.widget.Toast.LENGTH_SHORT).show(); }
            }).setNegativeButton("取消", null).setPositiveButton("使用所选应用", (dialog, which) -> { chosen.clear(); chosen.addAll(draft); refresh(); }).show();
    }

    private List<PhoneTaskApps.App> selected() {
        List<PhoneTaskApps.App> result = new ArrayList<>();
        for (String owner : chosen) for (PhoneTaskApps.App app : apps) if (app.owner().equals(owner)) { result.add(app); break; }
        return result;
    }
    private void refresh() {
        List<PhoneTaskApps.App> selected = selected();
        StringBuilder labels = new StringBuilder();
        for (PhoneTaskApps.App app : selected) {
            if (labels.length() > 0) labels.append(" → ");
            labels.append(app.label);
        }
        picker.setText(labels.length() == 0 ? "选择应用" : labels.toString());
        open.setEnabled(selected.size() == 1);
        if (begin != null) {
            PhoneTaskService service = PhoneTaskService.get();
            authorization.setVisibility(service == null ? View.VISIBLE : View.GONE);
            begin.setEnabled(service != null && !selected.isEmpty());
            if (service != null && service.active()) feedback.setText("有一项代办正在进行。开始新任务前请先结束它。");
        }
    }
    private void openAuthorization() {
        new AlertDialog.Builder(this).setTitle("手机代办权限")
            .setMessage("请在系统设置里启用“一隅 · 手机代办”。每次任务都会让你指定 App；未开始时不读取页面。桌面小鱼停靠在另一项权限里。")
            .setNegativeButton("稍后", null).setPositiveButton("打开系统设置", (dialog, which) -> {
                try { startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)); } catch (RuntimeException error) { feedback.setText("请在系统设置中打开无障碍服务。"); }
            }).show();
    }
    private void openApp() {
        List<PhoneTaskApps.App> selected = selected();
        if (selected.size() == 1 && PhoneTaskApps.open(this, selected.get(0))) {
            completePicker("已交给 Android 打开「" + selected.get(0).label + "」。");
        } else feedback.setText("系统没能打开该 App。");
    }
    private void chooseDocument() {
        try { startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), OPEN_DOCUMENT); }
        catch (RuntimeException error) { feedback.setText("这台手机没有可用的文件选择器。"); }
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != OPEN_DOCUMENT || result != RESULT_OK || data == null) return;
        Uri file = data.getData();
        if (file == null || !"content".equals(file.getScheme())) { feedback.setText("未取得可以打开的文件。"); return; }
        try {
            String mime = getContentResolver().getType(file);
            Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(file, mime == null ? "*/*" : mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(view, "选择阅读应用"));
            completePicker("已把所选文件交给 Android 的打开方式选择器。");
        } catch (RuntimeException error) { feedback.setText("没有可用的阅读应用，或文件已不可访问。"); }
    }
    private void begin() {
        if (!BuildConfig.PRIVATE_PHONE_USE || task == null) return;
        PhoneTaskService service = PhoneTaskService.get();
        String goal = task.getText().toString().trim();
        String safe = PhoneActionPolicy.outbound(goal, 600);
        if (safe.isEmpty()) { feedback.setText("请先写下要完成的事。"); return; }
        if (consentService != ChatService.current(this)) { feedback.setText("对话服务已改变，请重新打开展示授权的页面。"); return; }
        if (!modelConsent.isChecked()) { feedback.setText("请先确认这轮可用所选模型判断控件。"); return; }
        if (PhoneActionPolicy.privateField(goal)) { feedback.setText("请先在原 App 处理账号凭据、验证码或敏感步骤，再继续其他任务。"); return; }
        if (!consentService.ready(this)) { feedback.setText("先在手机的连接与设置里配置对话模型。"); return; }
        String receiptTurn = turn;
        if (service == null || service.active() || !service.start(this, safe, selected(), preview != null && preview.isChecked(), null,
                (phase, note) -> PhoneTaskStatus.record(receiptTurn, phase, note))) {
            feedback.setText("当前无法安全开始代办，请检查权限或结束正在进行的任务。"); return;
        }
        handedOff = true;
        stopService(new Intent(this, VoiceService.class));
        finish();
    }
    private void completePicker(String note) {
        handedOff = true;
        PhoneTaskStatus.record(turn, "submitted", note);
        PhoneTaskStatus.publish("submitted", note);
        finish();
    }
    @Override public void finish() {
        if (!handedOff) PhoneTaskStatus.record(turn, "cancelled", "已关闭确认页，未执行本次手机代办。");
        super.finish();
    }
    @Override protected void onResume() {
        super.onResume();
        if (PhoneAppLaunch.handles(getIntent())) {
            try { PhoneAppLaunch.resume(this, getIntent()); }
            finally { finish(); }
        } else if (picker != null) refresh();
    }
    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out); out.putStringArrayList("selected", new ArrayList<>(chosen));
        // Keep the user's draft only in Activity memory and the original launch request.
    }
    private TextView label(String value, int size, int color) {
        TextView view = new TextView(this); view.setText(value); view.setTextSize(size); view.setTextColor(color);
        view.setPadding(0, dp(7), 0, dp(8)); page.addView(view); return view;
    }
    private Button button(String name, Runnable action) {
        Button button = new Button(this); button.setText(name); button.setAllCaps(false); button.setOnClickListener(view -> action.run()); page.addView(button); return button;
    }
    private CheckBox check(String name, boolean checked) {
        CheckBox check = new CheckBox(this); check.setText(name); check.setTextColor(0xff3e4b3e); check.setChecked(checked); page.addView(check); return check;
    }
    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
}
