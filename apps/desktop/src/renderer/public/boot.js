/* 首屏前同步应用主题，避免闪烁：读取 appearance.tsx 写入的 localStorage 缓存（真实设置保存在 settings.json） */
;(function () {
  try {
    var d = document.documentElement
    var q = new URLSearchParams(location.search)
    var a = JSON.parse(localStorage.getItem('toolbox:appearance') || '{}')
    var t = q.get('theme') || a.theme || 'system'
    if (t === 'system') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'mist'
    d.setAttribute('data-theme', t)
    if (a.reduceTransparency || q.has('solid')) d.setAttribute('data-reduce-transparency', '')
    // 上次原生毛玻璃生效：首帧即透明，避免先画出不透明色块
    if (localStorage.getItem('toolbox:nativeGlassActive') === '1' && t !== 'graphite') d.setAttribute('data-native-glass', '')
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'mist')
  }
})()
