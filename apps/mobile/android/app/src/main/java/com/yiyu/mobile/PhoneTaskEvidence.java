package com.yiyu.mobile;

final class PhoneTaskEvidence {
    private static final java.util.regex.Pattern NAVIGATION = java.util.regex.Pattern.compile(
        "^(?:播放|暂停|继续播放|play|pause|搜索|查找|筛选|排序|展开|收起|下一页|上一页|查看详情|更多|更多选项|浏览|返回|关闭|取消|列表|目录|概览|搜索框|输入框|search|find|filter|sort|next page|previous page|details|more|back|close|cancel)$",
        java.util.regex.Pattern.CASE_INSENSITIVE);

    private PhoneTaskEvidence() { }

    static boolean meaningful(String quote) {
        return quote.length() >= 2 && PhoneActionPolicy.outbound(quote, 120).equals(quote)
            && !quote.matches(".*\\[(?:私密信息已隐藏|邮箱已隐藏|数字已隐藏)\\].*") && !NAVIGATION.matcher(quote).matches();
    }

    static String present(String app, String quote) { return "「" + app + "」界面显示「" + quote + "」。"; }

    static boolean directedScroll(int direction, int delta) {
        // A number close to zero may be a sentinel or a layout adjustment.
        return direction > 0 ? delta > 1 : delta < -1;
    }

    static boolean horizontal(String operation) { return "scroll_left".equals(operation) || "scroll_right".equals(operation); }

    static int scrollDirection(String operation) { return "scroll_down".equals(operation) || "scroll_right".equals(operation) ? 1 : -1; }
}
