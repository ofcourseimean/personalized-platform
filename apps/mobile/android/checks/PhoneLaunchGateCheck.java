package com.yiyu.mobile;

/** Run with javac PhoneLaunchGate.java PhoneLaunchGateCheck.java -d <classes>. */
final class PhoneLaunchGateCheck {
    private static int checks;

    private static void expect(boolean condition, String scenario) {
        if (!condition) throw new AssertionError(scenario);
        checks++;
    }

    public static void main(String[] args) {
        var gate = new PhoneLaunchGate<String>();
        String goal = "tv.danmaku.bili";
        String first = "space/phone/pc/1";
        String second = "space/phone/pc/2";
        var attempt = gate.issue(first, goal, 1500);
        expect(gate.issue(first, goal, 1500) == null, "duplicate foreground/background delivery");
        var next = gate.issue(second, goal, 1500);
        expect(next != null && !next.nonce().equals(attempt.nonce()), "same app, fresh request");
        expect(gate.consume(second, attempt.nonce(), 200) == null, "cannot cross task ids");
        expect(gate.consume(first, attempt.nonce(), 200) == attempt, "prompt direct resume");
        expect(gate.consume(first, attempt.nonce(), 201) == null, "no replay");
        expect(gate.replace(attempt, 90000) == null, "no notification after direct launch");

        expect(gate.consume(second, next.nonce(), 1500) == null, "silent block deadline");
        var tap = gate.replace(next, 91500);
        expect(tap != null && tap.value().equals(goal), "fallback preserves resolved target");
        expect(!gate.remove(next), "old watchdog cannot remove the tap");
        expect(gate.consume(second, next.nonce(), 1600) == null, "late automatic resume ignored");
        expect(gate.consume(second, tap.nonce(), 1700) == tap, "tap accepted");
        expect(gate.consume(second, tap.nonce(), 1701) == null, "duplicate tap ignored");

        var third = gate.issue("space/phone/pc/3", goal, 3000);
        gate.cancel(third.key());
        expect(gate.replace(third, 90000) == null, "cancel before fallback");
        expect(gate.consume(third.key(), third.nonce(), 1900) == null, "cancel before resume");
        var fourth = gate.issue("space/phone/pc/4", goal, 5000);
        var fifth = gate.issue("space/phone/pc/5", goal, 90000);
        expect(gate.consume(fourth.key(), fourth.nonce(), 5001) == null, "expired tap refused even before handler runs");
        for (String key : gate.keys()) gate.cancel(key);
        expect(gate.consume(fifth.key(), fifth.nonce(), 6000) == null, "stop or unpair invalidates all taps");
        System.out.println("Phone launch checks passed (" + checks + ")");
    }
}
