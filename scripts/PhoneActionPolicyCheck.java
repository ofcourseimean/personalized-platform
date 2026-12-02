package com.yiyu.mobile;

public final class PhoneActionPolicyCheck {
    private static int passed;
    private static void check(boolean condition, String name) {
        if (!condition) throw new AssertionError(name);
        passed++;
    }

    public static void main(String[] args) {
        String self = "com.yiyu.mobile", launcher = "com.miui.home";
        check(PhoneActionPolicy.canTarget("com.example.reader", self, launcher), "third-party app");
        check(!PhoneActionPolicy.canTarget(self, self, launcher), "self");
        check(!PhoneActionPolicy.canTarget(launcher, self, launcher), "launcher");
        check(!PhoneActionPolicy.canTarget("com.android.settings", self, launcher), "settings");
        check(!PhoneActionPolicy.canTarget("com.google.android.permissioncontroller", self, launcher), "permission dialog");
        check(!PhoneActionPolicy.canTarget("com.android.packageinstaller", self, launcher), "installer");
        check(!PhoneActionPolicy.canTarget("com.android.systemui", self, launcher), "system UI");
        String sample = "邮件 user@example.com，电话 13800138000，链接 https://example.test/foo；密码: demoSecret";
        String redacted = PhoneActionPolicy.outbound(sample, 200);
        check(!redacted.contains("user@example") && !redacted.contains("13800138000") && !redacted.contains("https://") && !redacted.contains("demoSecret"), "outbound minimization");
        check(PhoneActionPolicy.outbound("abcd📄", 5).equals("abcd"), "surrogate boundary");
        check(PhoneActionPolicy.outbound("验证码 546789", 100).contains("[数字已隐藏]"), "short verification code");
        check(PhoneActionPolicy.decide("click", "搜索", "", false, false, "", "查找课程") == PhoneActionPolicy.Decision.ALLOW, "search navigation");
        check(PhoneActionPolicy.decide("click", "发送", "", false, false, "", "发送材料") == PhoneActionPolicy.Decision.HANDOFF, "send gate");
        check(PhoneActionPolicy.decide("click", "付款", "", false, false, "", "去结算") == PhoneActionPolicy.Decision.HANDOFF, "payment gate");
        check(PhoneActionPolicy.decide("click", "删除项目", "", false, false, "", "打开项目") == PhoneActionPolicy.Decision.HANDOFF, "destructive gate");
        check(PhoneActionPolicy.decide("click", "课程资料", "", false, false, "", "打开资料") == PhoneActionPolicy.Decision.CONFIRM, "unknown effect pauses");
        check(PhoneActionPolicy.decide("fill", "搜索课程", "query", true, false, "数学", "查询数学") == PhoneActionPolicy.Decision.ALLOW, "explicit search input");
        check(PhoneActionPolicy.decide("fill", "验证码", "otp", true, false, "1234", "输入1234") == PhoneActionPolicy.Decision.HANDOFF, "reject protected input");
        check(PhoneActionPolicy.decide("fill", "查询", "search", true, false, "额外内容", "查询数学") == PhoneActionPolicy.Decision.HANDOFF, "no model-generated input");
        check(PhoneActionPolicy.decide("fill", "备注", "notes", true, false, "数学", "填写数学") == PhoneActionPolicy.Decision.CONFIRM, "ordinary text confirmation");
        check(PhoneActionPolicy.decide("back", "返回", "", false, false, "", "返回") == PhoneActionPolicy.Decision.CONFIRM, "back requires current presence");
        check(PhoneActionPolicy.decide("expand", "内容", "", false, false, "", "查看内容") == PhoneActionPolicy.Decision.ALLOW, "read-only expansion");
        System.out.println("Phone action policy passed " + passed + " checks");
    }
}
