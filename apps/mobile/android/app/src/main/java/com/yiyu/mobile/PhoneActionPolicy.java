package com.yiyu.mobile;

import java.util.Locale;
import java.util.regex.Pattern;

final class PhoneActionPolicy {
    enum Decision { ALLOW, CONFIRM, HANDOFF }
    private static final Pattern PRIVATE_FIELDS = Pattern.compile("password|passcode|pin.?code|one.?time.?code|otp|credential|captcha|passwordfield|验证码|密码|口令|指纹|支付码|身份证|银行卡", Pattern.CASE_INSENSITIVE);
    private static final Pattern HANDOFF = Pattern.compile("发送|发表|发布|下单|付费|订阅|开通会员|立即开通|续费|购买|结算|付款|支付|转账|汇款|打赏|删除|移除|清空|重置|覆盖|卸载|安装|开启权限|授予|授权|登录|登入|登出|注册|绑定|同意协议|提交|^(?:确认|确定|同意|完成|继续|OK|Confirm|Apply)$|\\b(?:send|post|publish|buy|checkout|pay|transfer|delete|erase|remove|uninstall|install|grant|sign in|log in|sign up|submit)\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern NAVIGATION = Pattern.compile("^(?:搜索|搜索框|搜一搜|搜索歌曲|搜索音乐|查找|筛选|排序|展开|收起|下一页|上一页|查看详情|更多选项|浏览|继续阅读|暂停|刷新|返回|关闭|取消|列表|目录|概览)(?:[（(].{0,36}[)）])?$|^(?:search|find|filter|sort|expand|collapse|next page|previous page|details|more options|pause|refresh|back|close|cancel|browse)$", Pattern.CASE_INSENSITIVE);
    private static final Pattern EMAIL = Pattern.compile("[A-Za-z0-9._%+\\-]{1,64}@[A-Za-z0-9.\\-]+\\.[A-Za-z]{2,}");
    private static final Pattern SECRET_VALUE = Pattern.compile("(?:\\btoken\\b|api.?key|密码|验证码|口令)\\s*[:：=]\\s*[^\\s，。；、<>]+", Pattern.CASE_INSENSITIVE);
    private static final Pattern PRIVATE_TEXT = Pattern.compile("https?://[^\\s，。；、<>]+|(?:\\d[ -]?){11,}|(?:sk-[A-Za-z0-9_\\-]{8,}|Bearer\\s+[^\\s，。；、<>]+)", Pattern.CASE_INSENSITIVE);
    private static final Pattern SHORT_SECRET = Pattern.compile("(?<!\\d)\\d{4,8}(?!\\d)");

    private PhoneActionPolicy() {}

    static boolean canTarget(String name, String self, String launcher) {
        if (name == null || !name.matches("[a-zA-Z0-9_]+(?:\\.[a-zA-Z0-9_]+)+") || name.equals(self) || name.equals(launcher)) return false;
        String lower = name.toLowerCase(Locale.ROOT);
        return !lower.equals("com.android.settings") && !lower.equals("com.android.systemui") && !lower.contains("permissioncontroller")
            && !lower.contains("packageinstaller") && !lower.startsWith("com.android.inputmethod") && !lower.contains("credentialmanager");
    }

    static boolean privateField(String value) { return PRIVATE_FIELDS.matcher(value).find(); }
    static boolean needsUser(String value) { return HANDOFF.matcher(value).find() || privateField(value); }

    static String outbound(String value, int maxLength) {
        String normalized = value.replaceAll("[\\p{Cc}\\p{Cf}]", " ").replaceAll("\\s+", " ").trim();
        normalized = SECRET_VALUE.matcher(normalized).replaceAll("[私密信息已隐藏]");
        normalized = EMAIL.matcher(normalized).replaceAll("[邮箱已隐藏]");
        normalized = PRIVATE_TEXT.matcher(normalized).replaceAll("[私密信息已隐藏]");
        if (privateField(normalized)) normalized = SHORT_SECRET.matcher(normalized).replaceAll("[数字已隐藏]");
        if (normalized.length() <= maxLength) return normalized;
        int limit = Character.isHighSurrogate(normalized.charAt(maxLength - 1)) ? maxLength - 1 : maxLength;
        return normalized.substring(0, limit);
    }

    static boolean search(String label, String viewId) {
        return (label + " " + resource(viewId)).toLowerCase(Locale.ROOT).matches(".*(?:搜索|查找|search|query|搜一搜).*");
    }

    private static String resource(String viewId) {
        return viewId.substring(viewId.lastIndexOf('/') + 1);
    }

    static Decision decide(String action, String label, String viewId, boolean editable, boolean checkable, String value, String goal) {
        if (needsUser(label) || needsUser(resource(viewId).replace('_', ' ')) || privateField(viewId)) return Decision.HANDOFF;
        if ("back".equals(action)) return Decision.CONFIRM;
        if ("scroll_down".equals(action) || "scroll_up".equals(action) || "scroll_left".equals(action) || "scroll_right".equals(action)) return Decision.ALLOW;
        if ("fill".equals(action) || "search".equals(action)) {
            if (!editable || value.isEmpty() || value.length() > 160 || !goal.contains(value) || !outbound(value, 160).equals(value)) return Decision.HANDOFF;
            if (search(label, viewId)) return Decision.ALLOW;
            return "fill".equals(action) ? Decision.CONFIRM : Decision.HANDOFF;
        }
        if ("long_click".equals(action)) return goal.contains("长按") && !label.isEmpty() ? Decision.CONFIRM : Decision.HANDOFF;
        if ("expand".equals(action) || "collapse".equals(action)) return Decision.ALLOW;
        if ("click".equals(action) || "select".equals(action)) return !checkable && NAVIGATION.matcher(label).matches() ? Decision.ALLOW : Decision.CONFIRM;
        return Decision.HANDOFF;
    }
}
