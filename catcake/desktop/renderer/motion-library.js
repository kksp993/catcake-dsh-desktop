// Hit already animates the body; only share the backward hop with the procedural reaction.
const recoilLift = [[0, 0], [0.22, 19], [0.43, 15], [0.73, -2], [1, 0]];

// One entry per action. A clip chain can be replaced as a whole, never piecemeal.
/** @type {import('./motion-contracts').MotionLibrary} */
export const motionLibrary = {
  version: 1,
  actions: [
    {
      id: 'act-duang', name: '果冻 Q 弹', desc: '轻轻弹两下', pool: 'click',
      triggers: ['click'], weight: 1, cooldownMs: 0,
      recipe: { body: { kind: 'proc', procedure: 'act-duang' } },
      css: { className: 'act-duang', animationName: 'duang' },
    }, {
      id: 'act-wiggle', name: '吼一嗓子', desc: '鼓起劲来打招呼', pool: 'click',
      triggers: ['click'], meows: ['preset3'], weight: 0.7, cooldownMs: 0,
      recipe: { body: { kind: 'clips', clips: ['Roar01AS', 'Roar01Loop', 'Roar01BS'], fallbackProc: 'act-wiggle' } },
      css: { className: 'act-wiggle', animationName: 'wiggle' },
    }, {
      id: 'act-spin', name: '空中转圈', desc: '腾空转一圈', pool: 'click',
      triggers: ['click'], weight: 0.65, cooldownMs: 0,
      recipe: { body: { kind: 'proc', procedure: 'act-spin' } },
      css: { className: 'act-spin', animationName: 'spin' },
    }, {
      id: 'act-hop', name: '跳一跳', desc: '任务完成时庆祝', pool: 'click',
      triggers: ['click', 'dsh.success'], weight: 1, cooldownMs: 0,
      recipe: { body: { kind: 'combo', clips: ['Jump', 'Landing'], lift: 'hop-lift', fallbackProc: 'act-hop' } },
      css: { className: 'act-hop', animationName: 'hop' },
    }, {
      id: 'act-tilt', name: '歪头说话', desc: '收到好友消息', pool: 'click',
      triggers: ['click', 'social.message'], weight: 1, cooldownMs: 0,
      recipe: { body: { kind: 'clips', clips: ['Talk01'], fallbackProc: 'act-tilt' } },
      css: { className: 'act-tilt', animationName: 'tilt' },
    }, {
      id: 'act-nod', name: '点头回应', desc: '接到任务时应声', pool: 'click',
      triggers: ['click', 'dsh.start'], weight: 1.3, cooldownMs: 700,
      recipe: { body: { kind: 'proc', procedure: 'act-nod' } },
      css: { className: 'act-nod', animationName: 'nod' },
    }, {
      id: 'act-lean', name: '好奇前倾', desc: '使用工具时探身', pool: 'click',
      triggers: ['click', 'dsh.tool'], weight: 1.1, cooldownMs: 1300,
      recipe: { body: { kind: 'proc', procedure: 'act-lean' } },
      css: { className: 'act-lean', animationName: 'lean' },
    }, {
      id: 'act-recoil', name: '短暂后缩', desc: '被戳时眯眼回应', pool: 'click',
      triggers: ['click', 'social.poke'], weight: 0.85, cooldownMs: 650,
      recipe: { body: { kind: 'proc', procedure: 'act-recoil' } },
      overrides: { 'social.poke': {
        body: { kind: 'combo', clips: ['Hit'], lift: 'recoil-lift', fallbackProc: 'act-recoil' },
        expression: { key: 'CloseEye', holdMs: 2500 },
      } },
      css: { className: 'act-recoil', animationName: 'recoil' },
    }, {
      id: 'act-tail-tap', name: '再戳？敲你哦', desc: '朝指针轻拍两下', pool: 'click', triggers: ['click'],
      meows: ['preset6'], weight: 1, cooldownMs: 1800, clickBias: 'repeated',
      recipe: { body: { kind: 'proc', procedure: 'act-tail-tap' } },
      css: { className: 'act-tail-tap', animationName: 'tailTap' },
    }, {
      id: 'act-tail-sweep', name: '月牙双扫', desc: '蓄力甩出两道弧光', pool: 'click', triggers: ['click'],
      weight: .55, cooldownMs: 4500, clickBias: 'repeated',
      recipe: { body: { kind: 'proc', procedure: 'act-tail-sweep' } },
      css: { className: 'act-tail-sweep', animationName: 'tailSweep' },
    }, {
      id: 'act-tail-secret', name: '尾巴先招了', desc: '扭过脸，尾尖冒心', pool: 'click', triggers: ['click', 'social.message'],
      meows: ['preset2'], weight: 1, cooldownMs: 3800,
      recipe: { body: { kind: 'proc', procedure: 'act-tail-secret' } },
      css: { className: 'act-tail-secret', animationName: 'tailSecret' },
    }, {
      id: 'act-tail-radar', name: '尾尖雷达', desc: '搜索时竖起尾巴探路', pool: 'click', triggers: ['click', 'dsh.search'],
      weight: .45, cooldownMs: 4000,
      recipe: { body: { kind: 'proc', procedure: 'act-tail-radar' } },
      css: { className: 'act-tail-radar', animationName: 'tailRadar' },
    }, {
      id: 'act-tail-scratch', name: '尾巴挠头', desc: '歪着头挠三下', pool: 'click', triggers: ['click'],
      weight: .8, cooldownMs: 3000, clickBias: 'curious',
      recipe: { body: { kind: 'proc', procedure: 'act-tail-scratch' } },
      css: { className: 'act-tail-scratch', animationName: 'tailScratch' },
    }, {
      id: 'act-tail-facepalm', name: '敲头捂脸', desc: '敲一下，闭眼捂住脸', pool: 'click', triggers: ['click', 'dsh.search-error'],
      meows: ['preset1'], weight: .65, cooldownMs: 4800,
      recipe: { body: { kind: 'proc', procedure: 'act-tail-facepalm' }, expression: { key: 'CloseEye', startMs: 620, holdMs: 1000 } },
      css: { className: 'act-tail-facepalm', animationName: 'tailFacepalm' },
    }, {
      id: 'act-question', name: '歪头问号', desc: '被戳或没搜到时歪头', pool: 'click', triggers: ['click', 'dsh.uncertain'],
      meows: ['preset1', 'preset4'], weight: 1.35, cooldownMs: 3500, clickBias: 'curious',
      recipe: { body: { kind: 'proc', procedure: 'act-question' } },
      css: { className: 'act-question', animationName: 'tailQuestion' },
    }, {
      id: 'idle-stretch', name: '伸懒腰', desc: '慢慢舒展身体', pool: 'idle',
      triggers: ['idle'], meows: ['preset1'], weight: 1, cooldownMs: 0,
      recipe: { body: { kind: 'proc', procedure: 'idle-stretch' } },
      css: { className: 'idle-stretch', animationName: 'idleStretch' },
    }, {
      id: 'idle-sway', name: '轻轻摇晃', desc: '放松地左右摆动', pool: 'idle',
      triggers: ['idle'], weight: 1.2, cooldownMs: 0,
      recipe: { body: { kind: 'proc', procedure: 'idle-sway' } },
      css: { className: 'idle-sway', animationName: 'idleSway' },
    }, {
      id: 'idle-look', name: '左右看看', desc: '环顾四周', pool: 'idle',
      triggers: ['idle'], weight: 1, cooldownMs: 0,
      recipe: { body: { kind: 'proc', procedure: 'idle-look' } },
      css: { className: 'idle-look', animationName: 'idleLook' },
    }, {
      id: 'idle-curl', name: '打盹', desc: '缩成一团小憩', pool: 'idle', restful: true,
      triggers: ['idle'], meows: ['preset7'], weight: 0.55, cooldownMs: 0,
      recipe: { body: { kind: 'proc', procedure: 'idle-curl' }, expression: { key: 'CloseEye', holdMs: 'body' } },
      css: { className: 'idle-curl', animationName: 'idleCurl' },
    }, {
      id: 'idle-sleepy-nod', name: '困倦点头', desc: '快睡着时又醒来', pool: 'idle', restful: true,
      triggers: ['idle'], meows: ['preset7'], weight: 0.7, cooldownMs: 25000,
      recipe: { body: { kind: 'proc', procedure: 'idle-sleepy-nod' }, expression: { key: 'CloseEye', holdMs: 1660 } },
      css: { className: 'idle-sleepy-nod', animationName: 'sleepyNod' },
    },
  ],
  procedures: {
    // Normalized time, CSS pixels (up positive), degrees, scale factors.
    'act-tail-tap': { durationMs: 1490, tail: 'tap', tracks: {
      ry: [[0,0],[.23,-12],[.38,10],[.55,-6],[.69,9],[1,0]],
      rz: [[0,0],[.27,-6],[.41,5],[.59,-4],[.71,5],[1,0]],
      sy: [[0,1],[.3,1.06],[.41,.9],[.57,1.05],[.71,.91],[1,1]],
    } },
    'act-tail-sweep': { durationMs: 1580, tail: 'sweep', tracks: {
      ry: [[0,0],[.2,-19],[.32,23],[.38,21],[.56,-19],[.71,26],[.78,19],[1,0]],
      rz: [[0,0],[.2,7],[.34,-9],[.54,7],[.72,-10],[1,0]],
      py: [[0,0],[.2,-2],[.32,11],[.53,0],[.71,14],[1,0]],
      sx: [[0,1],[.17,.91],[.76,.91],[1,1]],
      sy: [[0,1],[.2,.85],[.34,1.06],[.55,.89],[.72,1.06],[1,1]],
    } },
    'act-tail-secret': { durationMs: 2280, tail: 'secret', tracks: {
      ry: [[0,0],[.22,16],[.66,15],[.83,4],[1,0]],
      rz: [[0,0],[.31,-8],[.69,-7],[.88,2],[1,0]],
      py: [[0,0],[.3,5],[.55,1],[.7,5],[1,0]],
    } },
    'act-tail-radar': { durationMs: 2150, tail: 'radar', tracks: {
      ry: [[0,0],[.25,-8],[.47,17],[.64,-7],[.8,9],[1,0]],
      rz: [[0,0],[.23,-7],[.48,6],[.64,-8],[.81,-3],[1,0]],
      sx: [[0,1],[.18,.91],[.79,.91],[1,1]],
      py: [[0,0],[.25,6],[.49,1],[.78,9],[1,0]],
    } },
    'act-tail-scratch': { durationMs: 2080, tail: 'scratch', tracks: {
      rz: [[0,0],[.25,7],[.33,12],[.41,6],[.49,12],[.57,6],[.65,12],[.8,6],[1,0]],
      ry: [[0,0],[.23,11],[.7,13],[1,0]],
      sy: [[0,1],[.25,1],[.33,.93],[.41,1],[.49,.93],[.57,1],[.65,.93],[1,1]],
      py: [[0,0],[.26,6],[.75,6],[1,0]],
    } },
    'act-tail-facepalm': { durationMs: 1960, tail: 'facepalm', tracks: {
      rx: [[0,0],[.26,-7],[.36,14],[.49,7],[.67,13],[.78,11],[1,0]],
      rz: [[0,0],[.3,3],[.46,-9],[.75,-8],[1,0]],
      sy: [[0,1],[.26,1.07],[.36,.82],[.47,.97],[.75,.92],[1,1]],
      py: [[0,0],[.3,7],[.4,4],[.77,8],[1,0]],
    } },
    'act-question': { durationMs: 1830, tail: 'question', tracks: {
      rz: [[0,0],[.12,-4],[.32,14],[.45,11],[.69,13],[.9,-2],[1,0]],
      ry: [[0,0],[.27,12],[.68,10],[1,0]],
      py: [[0,0],[.32,9],[.68,7],[1,0]],
      sy: [[0,1],[.13,.94],[.32,1.08],[.65,1.04],[1,1]],
    } },
    // 果冻 Q 弹 duang
    'act-duang': { durationMs: 650, tracks: {
      sx: [[0, 1], [0.25, 1.22], [0.45, 0.88], [0.62, 1.08], [0.78, 0.97], [1, 1]],
      sy: [[0, 1], [0.25, 0.78], [0.45, 1.14], [0.62, 0.93], [0.78, 1.03], [1, 1]],
    } },
    // 扭动身子
    'act-wiggle': { durationMs: 700, tracks: {
      rz: [[0, 0], [0.2, -9], [0.4, 8], [0.6, -6], [0.8, 3], [1, 0]],
      sx: [[0, 1], [0.2, 1.05], [0.4, 0.96], [0.6, 1.03], [1, 1]],
      sy: [[0, 1], [0.2, 0.95], [0.4, 1.04], [0.6, 0.97], [1, 1]],
    } },
    // 跳起来空中转一圈再落地
    'act-spin': { durationMs: 950, tracks: {
      py: [[0, 0], [0.15, -3], [0.35, 34], [0.55, 34], [0.75, -1], [1, 0]],
      ry: [[0, 0], [0.35, 170], [0.55, 360], [1, 360]],
      sx: [[0, 1], [0.15, 1.15], [0.35, 0.8], [0.55, 0.8], [0.75, 1.1], [1, 1]],
      sy: [[0, 1], [0.15, 0.85], [0.35, 0.8], [0.55, 0.8], [0.75, 0.9], [1, 1]],
    } },
    // 开心跳一下
    'act-hop': { durationMs: 600, tracks: {
      py: [[0, 0], [0.25, -4], [0.55, 26], [0.8, -2], [1, 0]],
      sx: [[0, 1], [0.25, 1.15], [0.55, 0.92], [0.8, 1.06], [1, 1]],
      sy: [[0, 1], [0.25, 0.85], [0.55, 1.08], [0.8, 0.94], [1, 1]],
    } },
    // act-hop 的官方剪辑叠加层：只给腾空弧线不带挤压（挤压由 Jump/Landing 骨骼动画负责，
    // 双层挤压会「像海绵」）；时长对齐 Jump(1.57s)+Landing(0.80s) 连播
    'hop-lift': { durationMs: 2370, tracks: {
      py: [[0, 0], [0.08, -3], [0.28, 34], [0.55, 30], [0.75, -2], [1, 0]],
    } },
    // 疑惑歪头
    'act-tilt': { durationMs: 1000, tracks: {
      rz: [[0, 0], [0.3, -14], [0.65, -14], [1, 0]],
    } },
    // 先蹲低，再抬脸伸展，顶点停留一拍。
    'idle-stretch': { durationMs: 2400, tracks: {
      sx: [[0, 1], [0.15, 1.06], [0.46, 0.89], [0.65, 0.9], [0.87, 1.03], [1, 1]],
      sy: [[0, 1], [0.15, 0.87], [0.46, 1.32], [0.65, 1.29], [0.87, 0.95], [1, 1]],
      rx: [[0, 0], [0.16, 5], [0.5, -9], [0.66, -8], [0.89, 2], [1, 0]],
    } },
    // 左右换重心，最后一次小幅回摆。
    'idle-sway': { durationMs: 2800, tracks: {
      rz: [[0, 0], [0.22, 14], [0.58, -14], [0.86, 6], [1, 0]],
      px: [[0, 0], [0.2, -6], [0.56, 6], [0.84, -3], [1, 0]],
      py: [[0, 0], [0.22, 6], [0.4, 0], [0.58, 6], [0.74, 0], [0.86, 2], [1, 0]],
    } },
    // 待机：左右看看（3D 里用转脸）
    'idle-look': { durationMs: 2600, tracks: {
      ry: [[0, 0], [0.25, -26], [0.5, -26], [0.75, 26], [1, 0]],
    } },
    // 待机：蜷缩打盹
    'idle-curl': { durationMs: 2800, tracks: {
      sx: [[0, 1], [0.35, 0.94], [0.65, 0.94], [1, 1]],
      sy: [[0, 1], [0.35, 0.9], [0.65, 0.9], [1, 1]],
    } },
    'act-nod': { durationMs: 740, tracks: {
      rx: [[0,0],[0.15,-2],[0.43,10],[0.54,9],[0.82,-1.2],[1,0]],
      sy: [[0,1],[0.15,1.012],[0.46,0.957],[0.84,1.008],[1,1]],
    } },
    'act-lean': { durationMs: 1440, tracks: {
      rx: [[0, 0], [0.12, -4], [0.4, 18], [0.68, 16], [0.91, -2], [1, 0]],
      rz: [[0, 0], [0.14, 3], [0.43, -13], [0.68, -12], [0.9, 2], [1, 0]],
      ry: [[0, 0], [0.35, 13], [0.64, 10], [1, 0]],
      px: [[0, 0], [0.12, -2], [0.4, 6], [0.68, 6], [1, 0]],
      py: [[0, 0], [0.4, 13], [0.68, 12], [0.92, 0], [1, 0]],
      sx: [[0, 1], [0.12, 0.97], [0.4, 1.08], [0.68, 1.07], [1, 1]],
      sy: [[0, 1], [0.12, 0.97], [0.4, 1.08], [0.68, 1.07], [1, 1]],
      // 前倾时只放大正面，避免深度跟随宽度放大，把侧视的尾巴推到画面外。
      sz: [[0, 1], [0.38, 0.94], [0.68, 0.95], [1, 1]],
    } },
    'recoil-lift': { durationMs: 940, tracks: { py: recoilLift } },
    'act-recoil': { durationMs: 940, tracks: {
      rx: [[0, 0], [0.22, -16], [0.43, -13], [0.74, 5], [1, 0]],
      rz: [[0, 0], [0.23, 7], [0.43, 5], [0.76, -2], [1, 0]],
      px: [[0, 0], [0.22, -6], [0.43, -5], [0.74, 1], [1, 0]],
      py: recoilLift,
      sx: [[0, 1], [0.22, 0.8], [0.43, 0.83], [0.74, 1.04], [1, 1]],
      sy: [[0, 1], [0.22, 0.8], [0.43, 0.83], [0.74, 0.94], [0.87, 1.02], [1, 1]],
    } },
    'idle-sleepy-nod': { durationMs: 2500, tracks: {
      rx: [[0,0],[0.28,4],[0.48,5],[0.61,10],[0.68,10],[0.8,-2],[1,0]],
      rz: [[0,0],[0.46,2],[0.65,3.8],[0.87,-0.6],[1,0]],
      sy: [[0,1],[0.45,0.975],[0.63,0.93],[0.68,0.93],[0.82,1.016],[1,1]],
    } },
  },
};
