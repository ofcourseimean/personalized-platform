package com.yiyu.mobile;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import com.yiyu.mobile.PhoneTaskPlayback.Item;
import com.yiyu.mobile.PhoneTaskPlayback.Step;

final class PhoneTaskPlaybackCheck {
    private static int count;
    private static void expect(boolean condition, String scenario) {
        if (!condition) throw new AssertionError(scenario);
        count++;
    }
    private static Item button(String text, int group, int index) {
        return new Item("c" + index, text, "com.tencent.qqmusic:id/btn", new int[]{0, group, index}, true, false, false);
    }

    public static void main(String[] args) {
        String music = "com.tencent.qqmusic", qq = "com.tencent.mobileqq";
        Map<String, String> apps = new LinkedHashMap<>();
        apps.put(qq, "QQ"); apps.put("native.music", "音乐"); apps.put("reader.app", "阅读器");
        expect(PhoneTaskTargets.match(apps, "打开手机QQ音乐播放歌曲").isEmpty(), "missing music never opens QQ");
        apps.put(music, "QQ音乐");
        for (String prompt : List.of("打开我的手机QQ音乐播放歌曲", "在手机上帮我打开QQ音乐播放歌曲",
                "帮我打开手机的QQ音乐播放歌曲", "手机上打开一下QQ音乐播放歌曲")) {
            expect(PhoneTaskTargets.match(apps, prompt).equals(List.of(music)), prompt);
        }
        expect(PhoneTaskTargets.match(apps, "打开手机的QQ音乐播放歌曲").equals(List.of(music)), "longest name only");
        expect(PhoneTaskTargets.match(apps, "请帮我打开手机上的 QQ 音乐播放稻香").equals(List.of(music)), "spaced app");
        expect(PhoneTaskTargets.match(apps, "打开QQ音乐播放《QQ》").equals(List.of(music)), "title is data");
        expect(PhoneTaskTargets.match(apps, "打开阅读器搜索QQ音乐").equals(List.of("reader.app")), "query is data");
        expect(PhoneTaskTargets.match(apps, "打开QQ，再用阅读器打开").equals(List.of(qq, "reader.app")), "explicit switch");
        expect(PhoneTaskTargets.match(apps, "打开陌生应用搜索QQ").isEmpty(), "missing target");
        expect(PhoneTaskTargets.single(apps, "QQ Music").equals(music), "music alias");
        apps.put("another.reader", "阅读器");
        expect(PhoneTaskTargets.match(apps, "打开阅读器搜索历史").isEmpty(), "ambiguous app");
        PhoneTaskPlayback play = PhoneTaskPlayback.parse("打开手机的QQ音乐播放歌曲", "QQ音乐");
        Item resume = button("继续播放", 1, 1), pause = button("暂停", 1, 1);
        expect(!play.verified(List.of(resume)), "play button does not mean playing");
        expect(!play.verified(List.of(pause)), "unrelated pause icon");
        Item next = button("下一首", 1, 2), otherNext = button("下一首", 2, 3);
        expect(play.next(List.of(resume)) == null, "unmarked play button");
        expect(play.next(List.of(resume, otherNext)) == null, "unrelated next control");
        expect(!play.verified(List.of(pause, otherNext)), "unrelated pause and next");
        Item ad = new Item("c8", "播放", "music:id/ad_play_pause", new int[]{0, 2, 1}, true, false, false);
        expect(play.next(List.of(ad, otherNext)) == null, "do not play ad");
        Item player = new Item("c9", "播放", "music:id/mini_player_play", new int[]{0, 3, 1}, true, false, false);
        expect(play.next(List.of(player, ad)).id().equals(player.id()), "mini player control");
        Item active = new Item("c9", "暂停", "music:id/play_pause", player.path(), true, false, false);
        expect(play.verified(List.of(active)), "explicit player state");
        expect(!play.verified(List.of(active, button("请先登录", 2, 1))), "covered player");
        expect(PhoneActionPolicy.decide("click", "播放", "", false, false, "", "播放歌曲") == PhoneActionPolicy.Decision.CONFIRM,
            "generic play cannot bypass playback checks");
        Step start = play.next(List.of(resume, next));
        Item advertBadge = button("广告", 1, 8);
        expect(play.next(List.of(resume, next, advertBadge)) == null, "sponsored transport");
        expect(!play.verified(List.of(pause, next, advertBadge)), "sponsored pause");
        expect(play.verified(List.of(pause, next, button("广告", 2, 8))), "independent ad badge");
        expect(start.start() && start.id().equals(resume.id()), "resume button");
        expect(!play.trustedStart(start, List.of(resume)), "recheck disappearing context");
        play.sent(start, List.of(resume, next));
        expect(!play.verified(List.of(resume)) && play.next(List.of(resume)) == null, "no replay on missing evidence");
        expect(!play.verified(List.of(pause)), "same path alone is insufficient");
        expect(play.verified(List.of(pause, next)), "player play-to-pause transition");
        PhoneTaskPlayback song = PhoneTaskPlayback.parse("打开手机上的QQ音乐播放稻香", "QQ音乐");
        Item search = button("搜索", 2, 3), field = new Item("c7", "搜索歌曲", "query", new int[]{1, 1}, true, true, true);
        Item result = button("稻香 · 周杰伦", 2, 4), title = button("稻香", 1, 2);
        expect(!song.verified(List.of(pause, result)), "unrelated song in results");
        Item otherTitle = new Item("c9", "正在播放：稻香", "music:id/now_playing_title", new int[]{0, 2, 9}, false, false, false);
        expect(!song.verified(List.of(pause, otherTitle)), "another player title cannot verify");
        expect(song.next(List.of(resume, otherTitle)) == null, "another player title cannot authorize");
        expect(!song.verified(List.of(pause, button("稻香伴奏", 1, 2))), "different song");
        expect(song.next(List.of(search, resume)).id().equals(search.id()), "search requested song");
        Step fill = song.next(List.of(field));
        expect(fill.action().equals("fill") && fill.value().equals("稻香"), "exact query");
        song.sent(fill, List.of(field));
        Step submit = song.next(List.of(field));
        expect(submit.action().equals("search") && submit.value().equals("稻香"), "submit same query");
        song.sent(submit, List.of(field));
        expect(song.next(List.of(button("稻香伴奏", 2, 3))) == null, "no fuzzy result");
        expect(song.next(List.of(result, button("稻香", 2, 5))) == null, "ambiguous result");
        expect(song.next(List.of(result, button("请先登录", 3, 2))) == null, "login gate");
        expect(song.next(List.of(result, button("付费购买", 3, 2))) == null, "payment gate");
        Step select = song.next(List.of(result));
        expect(select.start() && select.id().equals(result.id()), "play exact result");
        song.sent(select, List.of(result));
        expect(!song.verified(List.of(result)), "click without playback state");
        expect(!song.trustedStart(select, List.of(result)), "unidentified row needs confirmation");
        Item row = new Item(result.id(), result.text(), "music:id/song_item", result.path(), true, false, false);
        expect(song.trustedStart(select, List.of(row)), "verified song row");
        Item suggestion = new Item(result.id(), result.text(), "music:id/search_suggestion", result.path(), true, false, false);
        expect(!song.trustedStart(select, List.of(suggestion)), "suggestion cannot start playback");
        Item check = new Item(result.id(), result.text(), "music:id/song_item", result.path(), false, false, false);
        expect(!song.trustedStart(select, List.of(check)), "checkbox cannot start playback");
        expect(song.blocked(List.of(title, pause, button("登录", 3, 2))), "login covers player");
        expect(song.blocked(List.of(title, pause, button("购买", 3, 2))), "purchase covers player");
        PhoneTaskPlayback quoted = PhoneTaskPlayback.parse("请用QQ音乐搜索并播放《稻香》。", "QQ音乐");
        expect(quoted.next(List.of(field)).value().equals("稻香"), "quoted song search");
        expect(PhoneTaskPlayback.parse("打开阅读器播放音乐视频", "阅读器") == null, "generic apps keep planner");
        expect(PhoneTaskPlayback.parse("打开QQ音乐播放视频", "QQ音乐") == null, "video is not a song");
        expect(song.verified(List.of(title, pause)), "player title and pause");
        expect(PhoneTaskPlayback.parse("在阅读器里查找书籍", "阅读器") == null, "ordinary app uses planner");
        expect(PhoneActionPolicy.decide("click", "确定", "app:id/ok", false, false, "", "") == PhoneActionPolicy.Decision.HANDOFF, "protected confirmation");
        expect(PhoneActionPolicy.decide("click", "播放", "app:id/pay_now", false, false, "", "") == PhoneActionPolicy.Decision.HANDOFF, "disguised payment");
        expect(PhoneActionPolicy.decide("search", "搜索", "", true, false, "其他", "播放稻香") == PhoneActionPolicy.Decision.HANDOFF, "unrequested query");
        System.out.println("Phone app scope and playback passed " + count + " checks");
    }
}
