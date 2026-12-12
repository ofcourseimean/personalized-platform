package com.yiyu.mobile;

final class PhoneTaskEvidenceCheck {
    private static void expect(boolean condition, String scenario) {
        if (!condition) throw new AssertionError(scenario);
    }

    public static void main(String[] args) {
        expect(PhoneTaskEvidence.directedScroll(1, 120), "downward viewport movement");
        expect(PhoneTaskEvidence.directedScroll(-1, -120), "upward viewport movement");
        expect(!PhoneTaskEvidence.directedScroll(1, -120), "movement in the opposite direction");
        expect(!PhoneTaskEvidence.directedScroll(-1, -1), "undefined or insignificant delta");
        expect(!PhoneTaskEvidence.directedScroll(1, 0), "unchanged viewport at boundary");
        expect(!PhoneTaskEvidence.meaningful("下一页"), "navigation label is not a task result");
        expect(!PhoneTaskEvidence.meaningful("记录：[邮箱已隐藏]"), "protected excerpt is not a result");
        expect(PhoneTaskEvidence.meaningful("搜索结果 3 条"), "observed count is valid evidence");
        expect(PhoneTaskEvidence.present("讲义", "搜索结果 3 条").equals("「讲义」界面显示「搜索结果 3 条」。"), "local evidence attribution");
        expect(PhoneTaskEvidence.horizontal("scroll_right") && PhoneTaskEvidence.scrollDirection("scroll_right") == 1, "horizontal right evidence");
        expect(PhoneTaskEvidence.horizontal("scroll_left") && PhoneTaskEvidence.scrollDirection("scroll_left") == -1, "horizontal left evidence");
        expect(!PhoneTaskEvidence.horizontal("scroll_down"), "do not use vertical displacement for carousel evidence");
        System.out.println("Phone evidence checks passed (12)");
    }
}
