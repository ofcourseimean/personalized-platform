package com.yiyu.mobile;

import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Objects;
import org.json.JSONArray;
import org.json.JSONObject;

final class PhoneTaskSnapshot {
    static final class Control {
        final String id, label, viewId, type;
        final int[] path;
        final Rect bounds;
        final boolean editable, checkable, checked;
        final List<String> actions;
        Control(String id, AccessibilityNodeInfo node, int[] path) {
            this.id = id; this.path = path;
            editable = node.isEditable(); checkable = node.isCheckable(); checked = node.isChecked() || node.isSelected();
            viewId = value(node.getViewIdResourceName()); type = value(node.getClassName());
            bounds = new Rect(); node.getBoundsInScreen(bounds);
            String title = nodeLabel(node);
            if (title.isEmpty() && node.isClickable() && !editable) title = childLabel(node, 2, new int[]{12});
            if (title.isEmpty() && editable && PhoneActionPolicy.search("", viewId)) title = "搜索框";
            if (title.isEmpty() && viewId.matches("(?i).*/(?:btn_|iv_|action_)?search(?:_button|_btn|_icon|_bar)?")) title = "搜索";
            label = PhoneActionPolicy.outbound(title.isEmpty() ? "" : title, 96);
            actions = supported(node);
        }
        boolean matches(Control next) {
            return label.equals(next.label) && Objects.equals(viewId, next.viewId) && type.equals(next.type) && bounds.equals(next.bounds)
                && editable == next.editable && checkable == next.checkable && checked == next.checked && actions.equals(next.actions);
        }
        boolean sameSurface(Control next) {
            return viewId.equals(next.viewId) && type.equals(next.type) && bounds.equals(next.bounds) && Arrays.equals(path, next.path);
        }
    }
    private record VisibleLine(int[] path, String text, Rect bounds, String view, boolean editable) { }

    final long revision;
    final int window;
    final String owner;
    final List<Control> controls = new ArrayList<>();
    final List<String> lines = new ArrayList<>();
    private final List<VisibleLine> visibleLines = new ArrayList<>();
    private final PhoneTaskSnapshot.Control scrollAnchor;
    private final int firstVisible;
    boolean sensitive, truncated;
    private int visited;

    private PhoneTaskSnapshot(long revision, AccessibilityNodeInfo root, Control scrollAnchor, int firstVisible) {
        this.revision = revision; window = root.getWindowId(); owner = value(root.getPackageName());
        this.scrollAnchor = scrollAnchor; this.firstVisible = firstVisible;
        scan(root, new int[0]);
    }
    static PhoneTaskSnapshot read(long revision, AccessibilityNodeInfo root) { return read(revision, root, null, -1); }
    static PhoneTaskSnapshot read(long revision, AccessibilityNodeInfo root, Control anchor, int firstVisible) {
        return new PhoneTaskSnapshot(revision, root, anchor, firstVisible);
    }

    private void scan(AccessibilityNodeInfo node, int[] path) {
        if (visited++ >= 400 || path.length > 24) { truncated = true; return; }
        if (!owner.equals(value(node.getPackageName()))) return;
        boolean protectedNode = protectedNode(node);
        if (node.isVisibleToUser() && protectedNode) { sensitive = true; return; }
        if (node.isVisibleToUser()) {
            String label = PhoneActionPolicy.outbound(nodeLabel(node), 120);
            if (!label.isEmpty() && !lines.contains(label)) {
                if (lines.size() < 36) lines.add(label); else truncated = true;
            }
            if (!label.isEmpty() && visibleLines.size() < 120) {
                Rect bounds = new Rect(); node.getBoundsInScreen(bounds);
                visibleLines.add(new VisibleLine(path, label, bounds, value(node.getViewIdResourceName()), node.isEditable()));
            }
            if (node.isEnabled() && !supported(node).isEmpty()) {
                if (controls.size() < 90) controls.add(new Control("c" + (controls.size() + 1), node, path)); else truncated = true;
            }
        }
        int count = node.getChildCount();
        int start = count > 72 && scrollAnchor != null && Arrays.equals(scrollAnchor.path, path) && firstVisible < count ? Math.max(0, firstVisible - 4) : 0;
        int end = Math.min(count, start + 72);
        if (start > 0 || end < count) truncated = true;
        for (int index = start; index < end && visited < 400; index++) {
            AccessibilityNodeInfo child = node.getChild(index);
            if (child == null) continue;
            int[] childPath = Arrays.copyOf(path, path.length + 1); childPath[path.length] = index;
            try { scan(child, childPath); } finally { child.recycle(); }
        }
        if (visited >= 400) truncated = true;
    }

    List<PhoneTaskPlayback.Item> playbackItems() {
        List<PhoneTaskPlayback.Item> items = new ArrayList<>();
        for (Control control : controls) {
            items.add(new PhoneTaskPlayback.Item(control.id, control.label, control.viewId, control.path,
                !control.checkable && control.actions.contains("click"), control.editable, control.actions.contains("search")));
        }
        for (VisibleLine line : visibleLines) {
            if (!line.editable) items.add(new PhoneTaskPlayback.Item("", line.text, line.view, line.path, false, false, false));
        }
        return items;
    }

    JSONObject json() throws Exception {
        JSONArray rows = new JSONArray();
        for (Control control : controls) {
            rows.put(new JSONObject().put("id", control.id).put("label", control.label)
                .put("type", control.type.substring(control.type.lastIndexOf('.') + 1)).put("selected", control.checked)
                .put("actions", new JSONArray(control.actions)));
        }
        return new JSONObject().put("revision", revision).put("controls", rows).put("visibleText", new JSONArray(lines)).put("partial", truncated);
    }

    Control byId(String id) {
        for (Control control : controls) if (control.id.equals(id)) return control;
        return null;
    }

    boolean supportsEvidence(String text) {
        if (!PhoneTaskEvidence.meaningful(text)) return false;
        for (String line : lines) if (line.contains(text)) return true;
        return false;
    }

    boolean hasContent() { return !lines.isEmpty() || !controls.isEmpty(); }
    boolean hasSurface(Control target) {
        return controls.stream().anyMatch(target::sameSurface);
    }
    String surfaceKey(Control target) {
        StringBuilder key = new StringBuilder();
        for (VisibleLine line : visibleLines) {
            if (line.path.length > target.path.length && below(line.path, target.path)) {
                key.append(line.text).append('|').append(line.bounds).append('\n');
            }
        }
        return key.toString();
    }
    private static boolean below(int[] path, int[] ancestor) {
        for (int index = 0; index < ancestor.length; index++) if (path[index] != ancestor[index]) return false;
        return true;
    }
    String key() {
        StringBuilder value = new StringBuilder(owner).append(':').append(window).append(':').append(lines);
        for (Control control : controls) value.append('\n').append(control.label).append('|').append(control.viewId)
            .append('|').append(control.type).append('|').append(control.bounds).append('|').append(Arrays.toString(control.path))
            .append('|').append(control.checked).append('|').append(control.actions);
        return value.toString();
    }

    static boolean protectedNode(AccessibilityNodeInfo node) {
        return node.isPassword() || Build.VERSION.SDK_INT >= 34 && node.isAccessibilityDataSensitive()
            || PhoneActionPolicy.privateField(value(node.getViewIdResourceName()) + " " + value(node.getHintText()) + " " + value(node.getContentDescription()));
    }

    static AccessibilityNodeInfo resolveFilled(AccessibilityNodeInfo root, PhoneTaskSnapshot next, Control expected) {
        // Focus and IME actions can change after filling a search field.
        for (Control control : next.controls) {
            if (control.editable && control.sameSurface(expected)) return resolve(root, control, next.owner);
        }
        return null;
    }

    static AccessibilityNodeInfo resolve(AccessibilityNodeInfo root, Control expected, String owner) {
        AccessibilityNodeInfo node = AccessibilityNodeInfo.obtain(root);
        for (int index : expected.path) {
            if (!owner.equals(value(node.getPackageName())) || protectedNode(node)) { node.recycle(); return null; }
            AccessibilityNodeInfo child = node.getChild(index);
            node.recycle(); node = child;
            if (node == null) return null;
        }
        if (!owner.equals(value(node.getPackageName())) || !node.isVisibleToUser() || !node.isEnabled() || protectedNode(node)
                || !expected.matches(new Control(expected.id, node, expected.path))) { node.recycle(); return null; }
        return node;
    }

    static boolean perform(AccessibilityNodeInfo node, String action, String text) {
        switch (action) {
            case "click": return node.performAction(AccessibilityNodeInfo.ACTION_CLICK);
            case "long_click": return node.performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK);
            case "select": return node.performAction(AccessibilityNodeInfo.ACTION_SELECT);
            case "expand": return node.performAction(AccessibilityNodeInfo.ACTION_EXPAND);
            case "collapse": return node.performAction(AccessibilityNodeInfo.ACTION_COLLAPSE);
            case "search":
                return Build.VERSION.SDK_INT >= 30 && node.isFocused() && text.equals(value(node.getText()))
                    && node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId());
            case "fill":
                Bundle input = new Bundle(); input.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text);
                return node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, input);
            case "scroll_up": return scroll(node, AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_UP.getId(), AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD);
            case "scroll_down": return scroll(node, AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_DOWN.getId(), AccessibilityNodeInfo.ACTION_SCROLL_FORWARD);
            case "scroll_left": return node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_LEFT.getId());
            case "scroll_right": return node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.getId());
            default: return false;
        }
    }

    private static boolean scroll(AccessibilityNodeInfo node, int directional, int relative) {
        return node.performAction(has(node, directional) ? directional : relative);
    }

    private static boolean has(AccessibilityNodeInfo node, int action) {
        for (AccessibilityNodeInfo.AccessibilityAction candidate : node.getActionList()) if (candidate.getId() == action) return true;
        return false;
    }

    private static List<String> supported(AccessibilityNodeInfo node) {
        if (!node.isEnabled()) return Collections.emptyList();
        List<String> result = new ArrayList<>(4);
        if (node.isEditable() && has(node, AccessibilityNodeInfo.ACTION_SET_TEXT)) result.add("fill");
        if (Build.VERSION.SDK_INT >= 30 && node.isEditable() && node.isFocused()
            && has(node, AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId())
            && PhoneActionPolicy.search(nodeLabel(node), value(node.getViewIdResourceName()))) result.add("search");
        if (node.isClickable() && has(node, AccessibilityNodeInfo.ACTION_CLICK)) result.add("click");
        if (node.isLongClickable() && has(node, AccessibilityNodeInfo.ACTION_LONG_CLICK)) result.add("long_click");
        if (has(node, AccessibilityNodeInfo.ACTION_SELECT)) result.add("select");
        if (has(node, AccessibilityNodeInfo.ACTION_EXPAND)) result.add("expand");
        if (has(node, AccessibilityNodeInfo.ACTION_COLLAPSE)) result.add("collapse");
        if (has(node, AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD) || has(node, AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_UP.getId())) result.add("scroll_up");
        if (has(node, AccessibilityNodeInfo.ACTION_SCROLL_FORWARD) || has(node, AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_DOWN.getId())) result.add("scroll_down");
        if (has(node, AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_LEFT.getId())) result.add("scroll_left");
        if (has(node, AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.getId())) result.add("scroll_right");
        return result;
    }

    // Many applications put the action on the row and the title on a
    // non-interactive child. Recompute it when resolving the live node too.
    private static String childLabel(AccessibilityNodeInfo parent, int depth, int[] remaining) {
        StringBuilder label = new StringBuilder();
        for (int i = 0; i < parent.getChildCount() && remaining[0]-- > 0; i++) {
            AccessibilityNodeInfo child = parent.getChild(i);
            if (child == null) continue;
            try {
                if (!value(parent.getPackageName()).equals(value(child.getPackageName())) || !child.isVisibleToUser()
                    || protectedNode(child) || child.isEditable() || child.isClickable()) continue;
                String text = nodeLabel(child);
                if (text.isEmpty() && depth > 1) text = childLabel(child, depth - 1, remaining);
                if (text.isEmpty()) continue;
                if (label.length() > 0) label.append(" · ");
                label.append(text);
            } finally { child.recycle(); }
        }
        return label.toString();
    }

    private static String nodeLabel(AccessibilityNodeInfo node) {
        String text = node.isEditable() ? value(node.getHintText()) : value(node.getText());
        return text.isEmpty() ? value(node.getContentDescription()) : text;
    }
    static String value(CharSequence value) { return value == null ? "" : value.toString(); }
}
