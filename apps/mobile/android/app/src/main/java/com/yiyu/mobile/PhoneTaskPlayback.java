package com.yiyu.mobile;

import java.util.Arrays;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** A single-app music request. Each proposed operation still goes through controller revalidation. */
final class PhoneTaskPlayback {
    record Item(String id, String text, String view, int[] path, boolean click, boolean fill, boolean enter) {
        String resource() { return view.substring(view.lastIndexOf('/') + 1); }
        boolean search() { return PhoneActionPolicy.search(text, view); }
        boolean pause() { return click && text.matches("(?i)(?:点击)?(?:暂停(?:播放|音乐|歌曲)?|pause)(?:按钮)?"); }
        boolean play() { return click && text.matches("(?i)(?:点击)?(?:(?:继续|开始|恢复)?播放(?:音乐|歌曲)?|play|resume)(?:按钮)?"); }
    }
    record Step(String action, String id, String value, boolean start) {}

    private static final Pattern REQUEST = Pattern.compile("(?:播放|放一首|放首|听一首|听首|放歌|听歌)(.*)$");
    private static final Pattern BARRIER = Pattern.compile(
        "^(?:登录|授权|立即支付|购买|确认付款|同意|接受|去登录|登录注册|注册|充值|支付|权限申请)$|登录后|请先登录|立即登录|登录即|一键登录|手机号登录|付费|确认支付|购买后|开通会员|立即开通|订阅后|仅限试听|仅可试听|开通.{0,8}畅听|同意并继续|隐私政策|请求授权|允许访问|sign in to|subscribe to",
        Pattern.CASE_INSENSITIVE);
    private final String title;
    private boolean filled, submitted;
    private Item started;

    private PhoneTaskPlayback(String title) { this.title = title; }

    static PhoneTaskPlayback parse(String goal, String app) {
        if (goal.matches(".*(?:不要|别播放|停止播放|暂停播放|播放列表|播放记录|播放历史|播放速度|如何播放|不能播放|无法播放).*")) return null;
        if (!app.matches("(?i).*(?:音乐|music|spotify|酷狗|酷我|汽水|网易云|虾米|播放器).*")
            || goal.matches(".*(?:播放视频|播放电影|播放直播|播放MV|播放短片).*")) return null;
        Matcher match = REQUEST.matcher(goal);
        if (!match.find()) return null;
        String query = match.group(1).trim().replaceFirst("[。！？!，,、~～吧]+$", "").trim();
        if (query.matches("(?:一首|一首歌|一首歌曲|一首音乐|首歌|歌|歌曲|音乐|一些歌|当前歌曲|上次的歌|上次的歌曲|一下|一下音乐|一下歌曲|任意歌曲|随机歌曲)")) query = "";
        query = query.replaceFirst("^(?:一下|一首|歌曲|音乐|首歌)[\\s:：]*", "").trim();
        if (query.matches("[《「“\"].+[》」”\"]")) query = query.substring(1, query.length() - 1).trim();
        if (query.length() > 100 || query.matches(".*(?:然后|之后|接着|并且|，|。|[;,；]).*")) return null;
        return new PhoneTaskPlayback(query);
    }

    boolean started() { return started != null; }
    String result(String app) {
        return "「" + app + "」播放器显示" + (title.isEmpty() ? "" : "《" + title + "》和") + "「暂停」按钮，已核对播放状态。";
    }

    private boolean matches(String label) {
        if (title.isEmpty()) return false;
        String name = label.replaceFirst("^(?:正在播放|当前播放|歌曲|单曲)[:： ]+", "").trim();
        return name.equalsIgnoreCase(title) || name.equalsIgnoreCase("《" + title + "》")
            || name.matches("(?i)" + Pattern.quote(title) + "(?: - | – |，|, | · | • ).+");
    }

    private static boolean playerControl(Item button, List<Item> items) {
        String resource = button.resource();
        if (resource.matches("(?i).*(?:mini_?player|play_?bar|now_?playing|play_?pause|music_?player|player_?control).*")) return true;
        int depth = button.path.length - 1;
        if (depth < 1) return false;
        for (Item other : items) {
            if (!other.click || other.fill || !other.text.matches("(?i)(?:上一首|下一首|next track|previous track)")) continue;
            if (other.path.length == button.path.length && !Arrays.equals(other.path, button.path)
                && Arrays.equals(Arrays.copyOf(other.path, depth), Arrays.copyOf(button.path, depth))) return true;
        }
        return false;
    }

    private static boolean inGroup(Item button, Item other) {
        int depth = button.path.length - 1;
        if (depth < 1 || other.path.length < depth || other.path.length > depth + 2) return false;
        for (int i = 0; i < depth; ++i) if (button.path[i] != other.path[i]) return false;
        return true;
    }

    private static boolean sponsored(Item button, List<Item> items) {
        for (Item item : items) {
            if (item != button && !inGroup(button, item)) continue;
            if (item.resource().matches("(?i).*(?:^|_)(?:ad|ads|banner|sponsor|video|promo|advert)(?:_|$).*")
                || item.text.matches("(?i)^(广告|推广|赞助|赞助内容|sponsored|advertisement|ad)$")) return true;
        }
        return false;
    }

    // Never borrow the title of the mini player for a button in another panel.
    private boolean playerTitle(Item button, List<Item> items) {
        if (button.fill || sponsored(button, items)) return false;
        if (title.isEmpty()) return playerControl(button, items);
        for (Item item : items) {
            if (!item.fill && inGroup(button, item) && matches(item.text)) return true;
        }
        return false;
    }

    boolean blocked(List<Item> items) {
        for (Item item : items) {
            if (BARRIER.matcher(item.text).find() || item.resource().matches("(?i).*(?:login_dialog|paywall|purchase_dialog|permission_dialog).*")) return true;
        }
        return false;
    }

    boolean verified(List<Item> items) {
        if (blocked(items)) return false;
        for (Item item : items) {
            if (item.pause() && playerTitle(item, items)) return true;
        }
        return false;
    }

    // A matching label alone might belong to a suggestion, a history entry
    // or an unrelated button. Only a song row or a play control can proceed
    // without the normal on-device confirmation for unknown effects.
    boolean trustedStart(Step step, List<Item> items) {
        if (!step.start || !"click".equals(step.action) || blocked(items)) return false;
        for (Item item : items) {
            if (!item.id.equals(step.id) || !item.click || item.fill) continue;
            if (item.play()) return playerTitle(item, items);
            if (!filled || !matches(item.text) || suggestion(item) || sponsored(item, items)) return false;
            if (item.resource().matches("(?i).*(?:song|track)_(?:item|row|name|title)|.*(?:item|row)_(?:song|track)")) return true;
            if (!submitted || !item.text.matches(".+(?: · | - | – | • ).+")) return false;
            for (Item label : items) if (label.text.matches("单曲|歌曲|歌曲列表|歌曲搜索结果")) return true;
        }
        return false;
    }

    private static boolean suggestion(Item item) {
        return item.resource().matches("(?i).*(?:suggest|history|keyword|recommend|completion).*");
    }

    Step next(List<Item> items) {
        if (started != null && started.play() || blocked(items)) return null;
        Item play = null, search = null, field = null, track = null;
        int plays = 0, tracks = 0, searches = 0;
        for (Item item : items) {
            if (item.play() && playerTitle(item, items)) { play = item; plays++; }
            if (item.fill && item.search()) {
                if (field != null) return null;
                field = item;
            }
            if (item.click && !item.fill && item.text.matches("(?i)(?:搜一搜|搜索(?:框|歌曲|音乐)?|查找|search)")) {
                search = item; searches++;
            }
            if (item.click && !item.fill && !suggestion(item) && matches(item.text) && !sponsored(item, items)) { track = item; tracks++; }
        }
        if (plays == 1) return new Step("click", play.id, "", true);
        if (started != null || title.isEmpty()) return null;
        if (filled && tracks == 1) {
            Step row = new Step("click", track.id, "", true);
            if (submitted || trustedStart(row, items)) return row;
        }
        if (submitted) return null;
        if (field != null && !filled) return new Step("fill", field.id, title, false);
        if (filled && field != null && field.enter) return new Step("search", field.id, title, false);
        if (searches == 1 && (!filled || field != null)) return new Step("click", search.id, "", false);
        if (filled && tracks == 1) return new Step("click", track.id, "", true);
        return null;
    }

    void sent(Step step, List<Item> items) {
        if (step.start) {
            for (Item item : items) if (item.id.equals(step.id)) started = item;
        } else if ("fill".equals(step.action)) filled = true;
        else if (filled) submitted = true;
    }
}
