// 自检：能走到这里说明远程脚本可加载、通知权限正常
$notification.post('TestFlight 自检', '脚本已加载', '参数类型=' + (typeof $argument) + '，能收到这条就说明通知正常。');
$done();
