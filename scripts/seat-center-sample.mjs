// Synthetic only. Keep the status in its own column; unrelated cells can
// contain misleading text such as 已预约, a number, or another date.
export function centerSample(day,mode='success') {
  const heading='<h2>预约信息列表</h2>'
  const header='<tr><th>预约号</th><th>预约空间</th><th>开始时间</th><th>结束时间</th><th>当前状态</th><th>预约目的</th><th>操作</th></tr>'
  const row=(status,code='F2C076',date=day,end='21:59:59',venue='文科图书馆')=>
    '<tr><td>TEST-PRIVATE</td><td>'+venue+'-二层-C区:'+code+'</td><td>'+date+' 10:56:08</td><td>'+date+' '+end+'</td><td>'+status+'</td><td>已预约</td><td><button>查看</button></td></tr>'
  const records={
    success:row('已预约'),wrong:row('已预约','F2C077'),otherDay:row('已预约','F2C076','2025-01-01'),
    otherTime:row('已预约','F2C076',day,'20:59:59'),otherVenue:row('已预约','F2C076',day,'21:59:59','西馆'),
    cancelled:row('已取消'),uncertain:row('审核中'),duplicate:row('已预约')+row('已预约'),
    hidden:'<tbody hidden>'+row('已预约')+'</tbody>',
  }
  return '<button>退出登录</button>'+heading+'<table>'+header+row('已使用')+row('已预约','F3C077')+(records[mode]??'')+'</table>'
}
