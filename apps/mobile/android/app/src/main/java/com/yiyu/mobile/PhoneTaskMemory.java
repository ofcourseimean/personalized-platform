package com.yiyu.mobile;

import java.util.ArrayDeque;
import java.util.Deque;
import org.json.JSONArray;
import org.json.JSONObject;

/** Task-scoped observations. Kept in memory and cleared when the controller ends. */
final class PhoneTaskMemory {
    private static final int MAX_EVIDENCE = 6;
    private static final int MAX_ACTIONS = 8;
    private record Evidence(String app, int window, String quote) {}
    private record Action(String app, int screen, String operation, String target) {}
    private final Deque<Evidence> evidence = new ArrayDeque<>();
    private final Deque<Action> actions = new ArrayDeque<>();

    void remember(PhoneTaskSnapshot screen, String app, String quote) {
        if (!screen.supportsEvidence(quote)) return;
        Evidence item = new Evidence(app, screen.window, quote);
        evidence.remove(item);
        evidence.addLast(item);
        if (evidence.size() > MAX_EVIDENCE) evidence.removeFirst();
    }

    String appForQuote(String quote) {
        for (var item = evidence.descendingIterator(); item.hasNext();) {
            Evidence value = item.next();
            if (quote.equals(value.quote())) return value.app();
        }
        return "";
    }

    boolean repeated(String app, PhoneTaskSnapshot screen, String operation, String target) {
        return repeated(app, screen, operation, target, 2);
    }

    boolean repeated(String app, PhoneTaskSnapshot screen, String operation, String target, int limit) {
        Action action = forScreen(app, screen, operation, target);
        int count = 0;
        for (Action previous : actions) {
            if (previous.screen() == action.screen() && previous.app().equals(action.app())
                && previous.operation().equals(operation) && previous.target().equals(action.target())
                && ++count >= limit) return true;
        }
        return false;
    }

    void record(String app, PhoneTaskSnapshot screen, String operation, String target) {
        actions.addLast(forScreen(app, screen, operation, target));
        if (actions.size() > MAX_ACTIONS) actions.removeFirst();
    }

    private Action forScreen(String app, PhoneTaskSnapshot screen, String operation, String target) {
        return new Action(app, screen.key().hashCode(), operation, PhoneActionPolicy.outbound(target, 96));
    }

    JSONObject view() throws Exception {
        JSONArray observations = new JSONArray();
        for (Evidence value : evidence) observations.put(new JSONObject().put("app", value.app()).put("quote", value.quote()));
        JSONArray recentActions = new JSONArray();
        for (Action value : actions) recentActions.put(new JSONObject().put("app", value.app()).put("operation", value.operation()).put("target", value.target()));
        return new JSONObject().put("observations", observations).put("recentActions", recentActions);
    }

    void clear() { evidence.clear(); actions.clear(); }
}
