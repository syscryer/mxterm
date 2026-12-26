// Local, in-memory prototype. No network probes, authentication or shell execution.
(() => {
  const root = document.querySelector('#connections');
  const $ = (selector) => root.querySelector(selector);
  const refined =
    root.dataset.layout === 'refined' || new URLSearchParams(location.search).get('layout') === 'refined';
  if (refined) {
    root.dataset.layout = 'refined';
    $('.desk').replaceChildren(document.getElementById('refined-home').content.cloneNode(true));
    $('.brand').replaceChildren($('[data-act=sidebar]'));
    root.querySelectorAll('[data-act=theme],.sys i').forEach((el) => el.remove());
  }
  const search = $('.lookup input'),
    modal = $('#mx-modal'),
    menu = $('#mx-menu');
  const html = (value) =>
    String(value).replace(
      /[&<>"']/g,
      (c) =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;',
        })[c],
    );
  const icon = (name, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="#mx-${name}"/></svg>`;
  const button = (action, glyph, label, cls = '', text = false) =>
    `<button type="button" data-act="${action}" class="${glyph && !text ? 'icon-only ' : ''}${cls}" title="${html(label)}" aria-label="${html(label)}">${glyph ? icon(glyph) : ''}${text ? html(label) : ''}</button>`;
  const cut = (value) => `<span class="cut" title="${html(value)}">${html(value)}</span>`;
  const groups = refined
    ? ['开发环境', '测试环境', '云主机', 'RDP 桌面', 'VNC 桌面', 'UULAN']
    : ['开发环境', '测试环境', '云服务器', '远程桌面', '虚拟机', '个人设备'];
  const defaults = { SSH: 22, RDP: 3389, UULAN: 47800, VNC: 5900 };
  const devices = { SSH: 'Ubuntu', RDP: 'Windows', UULAN: 'MonitorPlay', VNC: 'Monitor' };
  const systems = {
    MonitorPlay: 'UULAN',
    Monitor: 'VNC',
    Rockylinux: 'Rocky Linux',
    Apple: 'macOS',
    Centos: 'CentOS',
    Redhat: 'Red Hat',
    Archlinux: 'Arch Linux',
    Alpinelinux: 'Alpine Linux',
  };
  const samples = [
    ['开发主机', 'Ubuntu', 0, 3, 2, '主开发环境', 'dev'],
    ['Mac mini M4', 'MonitorPlay', 5, 15, 8, '设计工作站'],
    ['Windows 工作站', 'Windows', 3, 6, 24, '远程办公', 'demo'],
    ['API Gateway', 'Debian', 2, 23, 42, '网关服务', 'ops'],
    ['构建服务器', 'Centos', 0, 5, 65, '自动构建', 'build'],
    ['Redis · 测试', 'Rockylinux', 1, 7, 126, '缓存节点', 'test'],
    ['设计工作站', 'Monitor', 3, 0, 201, '图形桌面'],
    ['Web 前端', 'Ubuntu', 0, 4, 245, '预览环境', 'dev'],
    ['PostgreSQL', 'Debian', 1, 3, 340, '集成测试库', 'db'],
    ['备份服务器', 'Fedora', 2, 67, 390, '每日备份', 'ops'],
    ['Windows 11 Pro', 'Windows', 4, 8, 570, '应用兼容性测试', 'demo'],
    ['容器节点 01', 'Alpinelinux', 0, 2, 725, '容器运行环境', 'dev'],
    ['MacBook Pro', 'Apple', 5, 19, 1480, '笔记本', 'demo'],
    ['日志中心', 'Ubuntu', 2, 36, 1560, '日志归档', 'ops'],
    ['测试桌面', 'Windows', 3, 0, 2300, '浏览器测试', 'test'],
    ['开发沙箱', 'Archlinux', 4, 6, 2910, '临时环境', 'demo'],
    ['镜像仓库', 'Rockylinux', 0, 2, 3560, '容器镜像', 'dev'],
    ['媒体中心', 'MonitorPlay', 5, 22, 4490, '客厅主机'],
    ['数据分析', 'Redhat', 1, 5, 5300, '报表测试', 'data'],
    ['对象存储', 'Debian', 2, 78, 6640, '静态资源', 'ops'],
    ['Linux 桌面', 'Monitor', 4, 4, 7230, '桌面环境'],
    ['文档服务', 'Ubuntu', 2, 25, 8750, '内部文档', 'docs'],
    ['自动化测试', 'Fedora', 1, 8, 11000, '回归测试', 'test'],
    ['构建代理 02', 'Centos', 0, 2, 14560, '备用构建节点', 'build'],
    ['归档节点', 'Debian', 2, null, null, '冷备', 'ops'],
    ['新工作站', 'Windows', 3, null, null, '', 'demo'],
  ];
  // The two comparison states share these neutral fixtures and live counts.
  if (refined) {
    samples.splice(
      0,
      samples.length,
      ['Windows 工作站', 'Windows', 3, 0, 300, '远程办公', 'demo'],
      ['Mac mini M4', 'MonitorPlay', 5, 15, 360, '设计工作站'],
      ['Windows 11 Pro', 'Windows', 3, 1, 840, '', 'demo'],
      ['开发主机', 'Centos', 0, 5, 5760, '主开发环境', 'dev'],
      ['Web 前端', 'Ubuntu', 0, 3, 14400, '', 'dev'],
      ['容器节点 01', 'Centos', 0, 10, 15840, 'Kubernetes', 'ops'],
      ['构建服务器', 'Centos', 0, 0, 16000, '自动构建', 'build'],
      ['测试桌面', 'Windows', 3, 16, 16100, '', 'test'],
      ['日志中心', 'Centos', 2, 6, 21600, '日志归档', 'ops'],
      ['API Gateway', 'Debian', 2, 5, 23040, '', 'ops'],
      ['演示工作站', 'Windows', 3, 10, 23360, '演示环境', 'demo'],
      ['数据库测试', 'Rockylinux', 1, 0, 33120, '', 'test'],
      ['文件服务器', 'Redhat', 0, 0, 34560, '共享目录', 'demo'],
      ['镜像仓库', 'Ubuntu', 0, 4, 34900, '', 'dev'],
      ['Linux 桌面', 'Monitor', 4, 11, 35500, '图形桌面'],
      ['备份服务器', 'Fedora', 2, 67, 36000, '每日备份', 'ops'],
      ['开发沙箱', 'Archlinux', 1, 6, 38000, '', 'test'],
      ['对象存储', 'Debian', 2, 23, 39000, '', 'demo'],
      ['文档服务', 'Ubuntu', 2, 8, 40200, '', 'docs'],
      ['构建代理 02', 'Centos', 0, 2, 42000, '备用构建节点', 'build'],
      ['归档节点', 'Debian', 2, null, null, '冷备', 'ops'],
      ['新工作站', 'Windows', 3, null, null, '', 'demo'],
    );
    const pools = [
      ['编译节点', 'Ubuntu', 0, 6],
      ['容器节点', 'Centos', 0, 5],
      ['缓存服务', 'Rockylinux', 0, 4],
      ['数据服务', 'Debian', 0, 4],
      ['测试节点', 'Ubuntu', 1, 10],
    ];
    for (const [name, os, group, total] of pools) {
      for (let i = 1; i <= total; i++) {
        const n = samples.length;
        samples.push([
          name + ' ' + String(name === '容器节点' ? i + 1 : i).padStart(2, '0'),
          os,
          group,
          n % 6 === 0 ? 0 : (n % 17) + 1,
          44000 + n * 1200,
          '',
          'demo',
        ]);
      }
    }
  }
  let rows = samples.map(([name, os, group, ms, age, note, user = ''], i) => {
    const proto = Object.keys(devices).find((key) => devices[key] === os) || 'SSH';
    return {
      id: i + 1,
      name,
      os,
      group,
      ms,
      age,
      note,
      user,
      proto,
      port: defaults[proto],
      host: '203.0.113.' + (11 + i * 3),
      fav: (refined ? [3, 5] : [0, 1, 3, 8]).includes(i),
    };
  });
  let next = rows.length + 1,
    tabs = refined ? [] : [1, 2],
    active = 0,
    selected = 0,
    detail = false;
  let view = refined ? 'recent' : 'all',
    protocol = '',
    status = '',
    sort = 'age',
    direction = 1;
  let busy = false,
    toastTimer,
    anchor,
    visible = [],
    history = new Map();
  const opened = new Set(refined ? ['fav', 'recent', 4, 5] : [0]);
  const narrow = matchMedia('(max-width:800px)');
  const byId = (id) => rows.find((r) => r.id === id);
  const address = (r) => (r.user ? r.user + '@' : '') + r.host + ':' + r.port;
  const time = (m) =>
    m == null
      ? '从未连接'
      : m < 1
        ? '刚刚'
        : m < 60
          ? m + ' 分钟前'
          : m < 1440
            ? Math.floor(m / 60) + ' 小时前'
            : Math.floor(m / 1440) + ' 天前';
  const open = (r) => tabs.includes(r.id);
  const logo = (r) =>
    `<svg aria-hidden="true" class="logo" style="color:var(--os-${r.os},var(--mx-primary))"><use href="#mx-${r.os}"/></svg>`;
  const tile = (r, cls = '') =>
    `<span class="os ${cls}" title="${systems[r.os] || r.os}" style="color:var(--os-${r.os},var(--mx-primary))">${logo(r)}</span>`;
  const dot = '<span class="dot" title="会话已连接"></span>';
  const label = (key) =>
    ({ all: '全部连接', recent: '最近使用', live: '已连接', fav: '我的收藏' })[key] ?? groups[Number(key)];
  const inView = (r, key) =>
    key === 'all' ||
    (key === 'recent'
      ? r.age != null
      : key === 'live'
        ? open(r)
        : key === 'fav'
          ? r.fav
          : r.group === Number(key));
  const count = (key) => rows.filter((r) => inView(r, key)).length;
  const action = (a, id) => root.querySelector('[data-act="' + a + ':' + id + '"]');
  function signal(r) {
    if (busy) return '<span class="signal idle">' + icon('LoaderCircle', 'spin') + '检测中</span>';
    if (r.ms === null) return '<span class="signal idle">' + icon('CircleDashed') + '未检测</span>';
    if (!r.ms) return '<span class="signal failed">' + icon('WifiOff') + '超时</span>';
    const bars = r.ms < 12 ? 4 : r.ms < 60 ? 3 : 2;
    return `<span class="signal ${bars < 3 ? 'slow' : ''}"><b aria-hidden="true">${[4, 7, 10, 13].map((h, i) => '<i class="' + (i >= bars ? 'off' : '') + '" style="height:' + h + 'px"></i>').join('')}</b>${r.ms} ms</span>`;
  }
  function toast(message) {
    const el = $('#mx-toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), 2100);
  }
  function drawTabs() {
    const tab = (id, name, glyph) => `<div class="tab ${active === id ? 'current' : ''}" data-tab="${id}">
      <button data-act="tab:${id}" aria-current="${active === id ? 'page' : 'false'}">${glyph}${cut(name)}</button>
      ${id > 0 ? button('close:' + id, 'X', '关闭 ' + name, 'close-tab') : ''}</div>`;
    $('.title-session-tabs').innerHTML =
      tab(0, '首页', icon('House')) +
      tab(-1, '终端', icon(refined ? 'AppWindow' : 'SquareTerminal')) +
      tabs.map((id) => tab(id, byId(id).name, logo(byId(id)))).join('') +
      (refined && !tabs.length ? '' : button('add', 'Plus', '新建工作区标签'));
    $('.current').scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  const recentRows = () =>
    rows.filter((r) => r.age != null).sort((a, b) => a.age - b.age || (b.order || 0) - (a.order || 0));
  let visitOrder = 0;
  function repositoryTree() {
    const item = (r) => {
      const subtitle = (r.proto === 'SSH' ? '' : r.proto + ' · ') + address(r);
      return `<div class="leaf">
        <button class="item" data-act="pick:${r.id}" title="${html(r.name + ' · ' + subtitle)}">
          ${logo(r)}<span>${cut(r.name)}<small>${cut(subtitle)}</small></span>
        </button>
        ${button('fav:' + r.id, 'Star', (r.fav ? '取消收藏 ' : '加入收藏 ') + r.name, r.fav ? 'fav' : '')}
      </div>`;
    };
    function folder(key, name, items, glyph) {
      const expanded = opened.has(key);
      return `<button class="folder" aria-expanded="${expanded}" data-act="fold:${key}">
        ${icon(glyph || (expanded ? 'FolderOpen' : 'Folder'))}${cut(name)}<small>${items.length}</small>
      </button>${expanded && items.length ? '<div class="leaves">' + items.map(item).join('') + '</div>' : ''}`;
    }
    $('#mx-tree').innerHTML =
      folder(
        'fav',
        '收藏',
        rows.filter((r) => r.fav),
        'Star',
      ) +
      folder('recent', '最近', recentRows().slice(0, 5), 'Clock3') +
      `<div class="tree-tools"><span>连接</span>
        ${button('find', 'Search', '搜索连接')}${button('reload', 'RefreshCw', '刷新连接')}
        ${button('group', 'FolderPlus', '新增分组')}${button('new', 'Plus', '新增连接')}
      </div>` +
      groups
        .map((g, i) =>
          folder(
            i,
            g,
            rows.filter((r) => r.group === i),
          ),
        )
        .join('');
    markTree();
  }
  function repositoryList() {
    const query = search.value.trim().toLowerCase();
    const recent = recentRows();
    const ordered = recent.concat(rows.filter((r) => r.age == null));
    visible = ordered.filter(
      (r) => inView(r, view) && [r.name, address(r), r.note].join(' ').toLowerCase().includes(query),
    );
    root.querySelectorAll('.repository-toolbar nav button').forEach((el) => {
      el.setAttribute('aria-pressed', String(el.dataset.act === 'view:' + view));
    });
    $('[data-act=clear]').hidden = !search.value;
    root.querySelectorAll('[data-act=refresh],[data-act=reload]').forEach((el) => {
      el.disabled = busy;
      el.querySelector('svg').classList.toggle('spin', busy);
    });
    const latency = (r) =>
      busy || r.ms === null
        ? signal(r)
        : `<span class="probe ${r.ms ? '' : 'timeout'}"><span class="dot"></span>${r.ms ? r.ms + ' ms' : '超时'}</span>`;
    $('#mx-rows').innerHTML =
      visible
        .map(
          (
            r,
          ) => `<div class="entry ${selected === r.id ? 'selected' : ''}" data-row="${r.id}" tabindex="0" aria-label="${html(r.name)}，${r.proto}">
      ${tile(r)}
      <span class="when">${time(r.age)}<small>${r.age == null ? '等待首次连接' : '最近连接'}</small></span>
      ${latency(r)}
      <button class="profile" data-act="connect:${r.id}" aria-label="打开连接 ${html(r.name)}" title="${html(r.name + ' · ' + address(r))}">
        ${cut(r.name)}<small>${cut(address(r))}</small>
      </button>
      ${cut(r.note)}
      <span class="commands">
        ${button('connect:' + r.id, 'Play', '连接 ' + r.name)}
        ${button('edit:' + r.id, 'Pencil', '编辑 ' + r.name)}
        ${button('delete:' + r.id, 'Trash2', '删除 ' + r.name)}
      </span></div>`,
        )
        .join('') ||
      `<section class="empty">${icon('SearchX')}<strong>${query ? '暂无匹配连接' : view === 'fav' ? '暂无收藏' : view === 'recent' ? '暂无最近连接' : '暂无连接'}</strong>${query ? button('clear', 'X', '清空搜索', 'outline', true) : button('reset', 'ArrowLeft', '查看全部连接', 'outline', true)}</section>`;
    const totals = [
      ['连接', rows.length],
      ['分组', groups.length],
      ['收藏', count('fav')],
      ['本周连接', recent.filter((r) => r.age <= 7 * 1440).length],
    ];
    $('.metrics').innerHTML = totals.map(([key, n]) => `<div><dt>${key}</dt><dd>${n}</dd></div>`).join('');
    $('.activity').innerHTML =
      recent
        .slice(0, 2)
        .map(
          (r) =>
            `<button data-act="connect:${r.id}"><span class="dot"></span><span>${cut(r.name)}<small>${time(r.age)}</small></span></button>`,
        )
        .join('') || '<p class="muted">暂无最近活动</p>';
    markTree();
  }
  function showSummary(show) {
    root.classList.toggle('show-summary', show);
    $('[data-act=summary]').setAttribute('aria-expanded', String(show));
  }
  function compare(original) {
    root.classList.toggle('original', original);
    document.title = original ? 'mXterm · 原样模拟' : 'mXterm · 微调版';
  }

  function tree() {
    if (refined) return repositoryTree();
    const item = (r, cls = '') =>
      `<button class="item ${cls}" data-act="pick:${r.id}" title="${html(r.name + ' · ' + address(r))}">${logo(r)}${cut(r.name)}${open(r) ? dot : ''}</button>`;
    const nav = (key, glyph) =>
      `<button data-act="view:${key}" class="nav-button ${!active && view === key ? 'active' : ''}">${icon(glyph)}${label(key)}<small>${count(key)}</small></button>`;
    $('#mx-tree').innerHTML =
      `<section>${nav('all', 'Layers')}${nav('recent', 'Clock3')}${nav('live', 'Link2')}</section>
      <section><div class="tree-head"><button data-act="view:fav" class="star-head ${view === 'fav' && !active ? 'chosen' : ''}">${icon('Star')}我的收藏 <small>${count('fav')}</small></button>
      ${button('fold', opened.has('fold') ? 'ChevronRight' : 'ChevronDown', '展开或收起收藏')}</div>
      ${
        opened.has('fold')
          ? ''
          : rows
              .filter((r) => r.fav)
              .map((r) => item(r, 'quick'))
              .join('') || '<div class="quiet">暂无收藏</div>'
      }</section>
      <section><div class="tree-head">连接分组${button('group', 'FolderPlus', '新建分组')}</div>
      ${groups
        .map(
          (g, i) => `<div class="folder-line">
        <button class="chev" data-act="fold:${i}" aria-expanded="${opened.has(i)}" aria-label="展开或收起 ${html(g)}">${icon(opened.has(i) ? 'ChevronDown' : 'ChevronRight')}</button>
        <button class="group-name ${!active && view === String(i) ? 'active' : ''}" data-act="view:${i}">${icon(opened.has(i) ? 'FolderOpen' : 'Folder')}${cut(g)}<small>${count(i)}</small></button></div>
        ${
          opened.has(i)
            ? '<div class="branch">' +
              (rows
                .filter((r) => r.group === i)
                .map((r) => item(r))
                .join('') || '<div class="quiet">暂无连接</div>') +
              '</div>'
            : ''
        }`,
        )
        .join('')}</section>`;
    markTree();
  }
  function markTree() {
    root.querySelectorAll('#mx-tree .item').forEach((el) => {
      el.classList.toggle('chosen', el.dataset.act === 'pick:' + (active || selected));
    });
  }
  function list() {
    if (refined) return repositoryList();
    const query = search.value.toLowerCase().trim();
    const matches = (r) =>
      [r.name, address(r), r.proto, r.os, r.note, groups[r.group]].join(' ').toLowerCase().includes(query);
    visible = rows.filter(
      (r) =>
        (query ? matches(r) : inView(r, view)) &&
        (!protocol || r.proto === protocol) &&
        (!status || (status === '已连接' ? open(r) : status === '超时' ? r.ms === 0 : r.ms === null)),
    );
    const value = (r) =>
      sort === 'group' ? groups[r.group] : sort === 'ms' && r.ms === 0 ? Infinity : r[sort];
    visible.sort((a, b) => {
      const x = value(a),
        y = value(b);
      if (x == null || y == null) return (x == null) - (y == null);
      return direction * (typeof x === 'number' ? x - y : x.localeCompare(y, 'zh-CN', { numeric: true }));
    });
    if (!visible.some((r) => r.id === selected)) selected = detail && visible.length ? visible[0].id : 0;
    if (!visible.length) detail = false;
    $('.bar h1').innerHTML = cut(query ? '搜索结果' : label(view)) + '<small>' + visible.length + '</small>';
    $('.lookup kbd').hidden = !!search.value;
    $('[data-act=clear]').hidden = !search.value;
    $('[data-act=details]').disabled = !visible.length;
    $('[data-act=details]').setAttribute('aria-pressed', String(detail));
    $('[data-act=filter]').setAttribute('aria-pressed', String(!!(protocol || status)));
    $('[data-act=filter] span').textContent = [protocol, status].filter(Boolean).join(' · ') || '筛选';
    $('[data-act=refresh]').disabled = busy;
    $('[data-act=refresh] svg').classList.toggle('spin', busy);
    const columns = {
      name: '名称 / 地址',
      proto: '协议',
      group: '分组',
      ms: '延迟',
      age: '最后连接',
      note: '备注',
    };
    $('#mx-head').innerHTML =
      Object.entries(columns)
        .map(
          ([key, title]) =>
            `<button data-act="sort:${key}" class="${sort === key ? 'sorted' : ''}" title="按${title}排序">${title}${icon(sort !== key ? 'ArrowUpDown' : (direction === 1) !== (key === 'age') ? 'ArrowUp' : 'ArrowDown')}</button>`,
        )
        .join('') + '<span>操作</span>';
    $('#mx-rows').innerHTML =
      visible
        .map(
          (
            r,
          ) => `<div class="record ${selected === r.id ? 'selected' : ''}" tabindex="0" data-row="${r.id}" aria-label="${html(r.name)}，${r.proto}，${open(r) ? '已连接' : '未打开'}">
      <div class="cell">${tile(r)}<div class="host"><div class="line"><strong class="cut" title="${html(r.name)}">${html(r.name)}</strong>${r.fav ? icon('Star') : ''}${open(r) ? '<span class="connected">' + dot + '已连接</span>' : ''}</div>
      <small class="cut" title="${html(address(r))}">${html(address(r))}</small></div></div>
      <span class="proto">${r.proto}</span><span class="group line">${icon('Folder')}${cut(groups[r.group])}</span>
      ${signal(r)}<span class="ago">${time(r.age)}</span><span class="note cut" title="${html(r.note)}">${html(r.note || '—')}</span>
      <div class="controls">${button('connect:' + r.id, open(r) ? 'ArrowUpRight' : 'Play', (open(r) ? '切换到 ' : '连接 ') + r.name, 'go')}${button('more:' + r.id, 'Ellipsis', '更多操作 ' + r.name)}</div></div>`,
        )
        .join('') ||
      `<section class="empty">${icon('SearchX')}<strong>${query || protocol || status ? '没有匹配的连接' : '暂无连接'}</strong>${button('reset', 'ArrowLeft', '查看全部连接', 'outline', true)}</section>`;
    $('#mx-count').innerHTML =
      `<span>${icon('Server')}${rows.length} 个连接</span><span>${icon('Folder')}${groups.length} 个分组</span><span>${icon('Star')}${count('fav')} 个收藏</span><span>${dot}${tabs.length} 个已连接</span>`;
    markTree();
    drawDetail();
  }
  function drawDetail() {
    const r = byId(selected),
      pane = $('#mx-detail');
    pane.hidden = !detail || !r;
    if (pane.hidden) {
      pane.innerHTML = '';
      return;
    }
    const pairs = [
      ['协议', r.proto],
      ['主机', r.host],
      ['端口', r.port],
      ['用户名', r.user || '—'],
      ['分组', groups[r.group]],
      ['最后连接', time(r.age)],
      ['备注', r.note || '—'],
    ];
    const points = [
      0.52, 0.47, 0.48, 0.49, 0.38, 0.41, 0.62, 0.38, 0.42, 0.25, 0.32, 0.51, 0.39, 0.44, 0.46, 0.62, 0.58,
      0.29, 0.43, 0.37, 0.47, 0.52, 0.48, 0.28, 0.49, 0.41, 0.59, 0.5, 0.36, 0.45, 0.43,
    ];
    pane.innerHTML = `<div class="split" data-pane="right" role="separator" tabindex="0" aria-label="调整详情宽度" aria-orientation="vertical"></div><div class="inner">
      <div class="spread"><h2>连接详情</h2>${button('details', 'X', '关闭详情')}</div>
      <section><div class="cell">${tile(r, 'large')}<div style="min-width:0"><h3 class="cut" title="${html(r.name)}">${html(r.name)}</h3><div class="muted">${open(r) ? '已连接' : '未连接'} · ${systems[r.os] || r.os}</div></div></div>
        <div class="actions">${button('connect:' + r.id, open(r) ? 'ArrowUpRight' : 'Play', open(r) ? '切换到会话' : '连接', 'primary', true)}${button('edit:' + r.id, 'Pencil', '编辑连接', 'outline')}${button('fav:' + r.id, 'Star', r.fav ? '取消收藏' : '加入收藏', 'outline ' + (r.fav ? 'fav' : ''))}</div></section>
      <section><dl>${pairs.map(([k, v]) => `<dt>${k}</dt><dd>${k === '主机' ? '<div class="line">' + cut(v) + button('copy:' + r.id, 'Copy', '复制主机地址', 'copy') + '</div>' : html(v)}</dd>`).join('')}</dl></section>
      <section><div class="spread"><h2>网络延迟</h2>${signal(r)}</div>
      ${r.ms && !busy ? `<svg class="trend" viewBox="0 0 300 65" preserveAspectRatio="none" aria-label="延迟趋势示例"><path d="M0 10H300 M0 32H300 M0 54H300" stroke="var(--mx-line)" stroke-dasharray="3 3"/><polyline points="${points.map((v, i) => i * 10 + ',' + v * 65).join(' ')}"/></svg><small class="muted">最近 30 次检测 · 模拟数据</small>` : '<p class="muted">' + (busy ? '正在检测延迟…' : r.ms === 0 ? '探测超时，可尝试重新检测。' : '尚未检测网络延迟。') + '</p>'}</section></div>`;
  }
  function session() {
    const pane = $('#mx-session');
    pane.hidden = !active;
    $('.desk').hidden = !!active;
    if (!active) {
      pane.innerHTML = '';
      return;
    }
    const r = byId(active),
      name = r?.name || '本地终端';
    const screen = r && r.proto !== 'SSH';
    const prompt = r ? (r.user || 'demo') + '@' + r.host + ' ~ $' : 'PS C:&#92;Demo&gt;';
    const lines = history.get(active) || [];
    pane.innerHTML = `<header class="spread"><span class="line">${button('tab:0', 'ArrowLeft', '返回首页')}${r ? logo(r) : icon('SquareTerminal')}${cut(name)}</span>
      ${r ? button('close:' + r.id, 'Unplug', '断开', 'outline', true) : button('clean', 'Trash2', '清屏')}</header>
      ${
        screen
          ? `<section class="empty">${logo(r)}<strong>${html(name)}</strong><p>${r.proto} · ${html(r.host)} · 模拟会话</p>${button('tab:0', 'House', '返回首页', 'outline', true)}</section>`
          : `<div class="screen"><pre>${html(name)} · 模拟终端    help / whoami / pwd / clear\n\n${html(lines.join('\n'))}</pre>
        <label class="prompt"><span>${r ? html(prompt) : prompt}</span><input aria-label="模拟终端输入" spellcheck="false" autocomplete="off"></label></div>`
      }
      <footer class="floor"><span class="line">${dot}${r ? html(address(r)) : '本地终端'}</span><span>仅演示，不访问真实设备</span></footer>`;
    if (!screen) {
      const input = $('.prompt input');
      input.focus();
      input.onkeydown = (e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        const cmd = input.value.trim(),
          reply = {
            help: 'whoami   pwd   clear   help',
            whoami: r?.user || 'demo',
            pwd: r ? '/home/' + (r.user || 'demo') : 'C:\\Demo',
          };
        if (cmd === 'clear') lines.length = 0;
        else
          lines.push(
            $('.prompt span').textContent + ' ' + cmd,
            Object.hasOwn(reply, cmd) ? reply[cmd] : '模拟终端，请输入 help 查看示例命令。',
          );
        history.set(active, lines);
        $('.screen pre').textContent = name + ' · 模拟终端\n\n' + lines.join('\n');
        input.value = '';
        $('.screen').scrollTop = $('.screen').scrollHeight;
      };
    }
  }
  function render() {
    tree();
    drawTabs();
    list();
    session();
  }
  function go(id) {
    active = id;
    if (refined) showSummary(false);
    if (id > 0 && !tabs.includes(id)) {
      tabs.push(id);
      byId(id).age = 0;
      if (refined) byId(id).order = ++visitOrder;
    }
    if (narrow.matches) root.classList.add('hide-left');
    render();
  }
  function close(id) {
    history.delete(id);
    tabs = tabs.filter((t) => t !== id);
    go(active === id ? 0 : active);
  }
  function focusRow(id) {
    $('[data-row="' + id + '"]')?.focus({ preventScroll: true });
  }
  function highlight(id) {
    selected = id;
    markTree();
    root
      .querySelectorAll('[data-row]')
      .forEach((n) => n.classList.toggle('selected', Number(n.dataset.row) === id));
    if (refined) return;
    $('.bar [data-act=details]').setAttribute('aria-pressed', String(detail));
    drawDetail();
  }
  function pick(id, reveal = true) {
    if (refined) {
      highlight(id);
      focusRow(id);
      $('[data-row="' + id + '"]')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    detail = reveal;
    if (!$('#mx-rows [data-row="' + id + '"]') || active) {
      selected = id;
      view = 'all';
      protocol = status = search.value = '';
      go(0);
    } else {
      if (narrow.matches) root.classList.add('hide-left');
      highlight(id);
    }
    focusRow(id);
    $('[data-row="' + id + '"]')?.scrollIntoView({ block: 'nearest' });
  }
  function changeView(key) {
    view = key;
    selected = 0;
    detail = false;
    protocol = status = search.value = '';
    go(0);
    $('.grid').scrollTop = 0;
  }
  function refresh() {
    busy = true;
    list();
    setTimeout(() => {
      rows.forEach((r) => {
        if (r.ms !== 0) r.ms = Math.max(1, (r.ms || 8) + Math.floor(Math.random() * 7) - 3);
      });
      busy = false;
      list();
      toast(
        '模拟检测完成，' + count('all') + ' 个连接中有 ' + rows.filter((r) => r.ms === 0).length + ' 个超时',
      );
    }, 1100);
  }
  function dismiss(restore = false) {
    menu.hidden = true;
    menu.innerHTML = '';
    if (restore) anchor?.focus({ preventScroll: true });
    anchor = null;
  }
  function popup(el, markup, event) {
    anchor = el;
    menu.hidden = false;
    menu.innerHTML = markup;
    const rect = el.getBoundingClientRect();
    const bounds = root.getBoundingClientRect();
    const x = event?.clientX ?? rect.right - menu.offsetWidth;
    const y = event?.clientY ?? rect.bottom + 5;
    menu.style.left = Math.max(bounds.left + 6, Math.min(x, bounds.right - menu.offsetWidth - 6)) + 'px';
    menu.style.top = Math.max(bounds.top + 6, Math.min(y, bounds.bottom - menu.offsetHeight - 6)) + 'px';
    menu.querySelector('button')?.focus({ preventScroll: true });
  }
  function option(act, glyph, text, checked = false, cls = '') {
    return button(act, glyph, text, cls, true).replace(
      '</button>',
      (checked ? icon('Check', 'tick') : '') + '</button>',
    );
  }
  function context(el, id, event) {
    const r = byId(id);
    if (el.matches('.item') && !$('[data-row="' + id + '"]')) {
      detail = false;
    }
    highlight(id);
    popup(
      el,
      [
        option('connect:' + id, open(r) ? 'ArrowUpRight' : 'Play', open(r) ? '切换到会话' : '连接'),
        refined ? '' : option('pick:' + id, 'PanelRight', '查看详情'),
        '<hr>',
        option('fav:' + id, 'Star', r.fav ? '取消收藏' : '加入收藏'),
        option('copy:' + id, 'Copy', '复制主机地址'),
        option('edit:' + id, 'Pencil', '编辑连接'),
        option('duplicate:' + id, 'Files', '复制连接'),
        '<hr>',
        option('delete:' + id, 'Trash2', '删除连接', false, 'danger'),
      ].join(''),
      event,
    );
  }
  function filter(el) {
    const opts = (key, values, current) =>
      values.map((v) => option(key + ':' + v, null, v || '全部', v === current)).join('');
    popup(
      el,
      '<small>连接协议</small>' +
        opts('proto', ['', ...Object.keys(defaults)], protocol) +
        '<hr><small>会话与探测</small>' +
        opts('status', ['', '已连接', '超时', '未检测'], status) +
        '<hr>' +
        option('unfilter', 'RefreshCw', '清除筛选'),
    );
  }
  function dialog(title, body, submit, callback, danger = false) {
    modal.innerHTML = `<form><div class="dialog-head"><h2 id="mx-caption">${html(title)}</h2>${button('cancel', 'X', '关闭')}</div>
      <div class="fields">${body}<p class="danger" role="alert" hidden></p></div>
      <div class="actions">${button('cancel', null, submit ? '取消' : '完成', 'outline', true)}${submit ? `<button class="${danger ? 'remove' : 'primary'}">${submit}</button>` : ''}</div></form>`;
    modal.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      const error = callback?.(Object.fromEntries(new FormData(e.target)));
      if (error) {
        const alert = modal.querySelector('[role=alert]');
        alert.textContent = error;
        alert.hidden = false;
        return;
      }
      modal.close();
    };
    modal.showModal();
  }
  const field = (name, label, value = '', extra = '') =>
    `<label>${label}<input name="${name}" autocomplete="off" value="${html(value)}" ${extra}></label>`;
  function choices(list, current) {
    return (
      '<div class="choices">' +
      list
        .map(
          (v, i) =>
            `<button type="button" data-choice="${i}" aria-pressed="${v === current}">${html(v)}</button>`,
        )
        .join('') +
      '</div>'
    );
  }
  function choose(section, fn) {
    section.onclick = (e) => {
      const target = e.target.closest('[data-choice]');
      if (!target) return;
      [...section.children].forEach((el) => el.setAttribute('aria-pressed', String(target === el)));
      fn(Number(target.dataset.choice));
    };
  }
  function edit(id, duplicate = false) {
    const src = byId(id),
      editing = src && !duplicate;
    let proto = src?.proto || 'SSH',
      group = src?.group ?? (Number(view) || 0);
    dialog(
      editing ? '编辑连接' : duplicate ? '复制连接' : '新建连接',
      '<div>协议' +
        choices(Object.keys(defaults), proto) +
        '</div>' +
        field(
          'name',
          '名称',
          src ? src.name + (duplicate ? ' 副本' : '') : '',
          'required autofocus maxlength="70" placeholder="连接名称"',
        ) +
        '<div class="pair">' +
        field('host', '主机', src?.host, 'required placeholder="demo.example"') +
        field('port', '端口', src?.port || defaults[proto], 'type="number" min="1" max="65535" required') +
        '</div>' +
        field('user', '用户名（可选）', src?.user) +
        '<div>分组' +
        choices(groups, groups[group]) +
        '</div>' +
        field('note', '备注（可选）', src?.note) +
        '<small class="muted">仅保存在当前预览，刷新后还原。</small>',
      editing ? '保存' : '创建',
      (data) => {
        if (!data.name.trim() || !data.host.trim()) return '请填写名称和主机。';
        const nextRow = {
          ...data,
          group,
          proto,
          os: src?.proto === proto ? src.os : devices[proto],
          port: Number(data.port),
        };
        if (editing) {
          if (src.host !== data.host || src.port !== nextRow.port || src.proto !== proto) {
            src.ms = null;
            close(src.id);
          }
          Object.assign(src, nextRow);
        } else rows.unshift({ ...nextRow, id: next++, ms: null, age: null, fav: false });
        changeView('all');
        pick(editing ? id : next - 1);
        toast(editing ? '已保存连接' : '已添加连接');
      },
    );
    const [p, g] = modal.querySelectorAll('.choices');
    choose(p, (i) => {
      proto = Object.keys(defaults)[i];
      modal.querySelector('[name=port]').value = defaults[proto];
    });
    choose(g, (i) => (group = i));
  }
  function transfer(incoming) {
    if (incoming) {
      dialog(
        '导入连接',
        '<p>将以下两条示例连接加入「测试环境」。</p><p class="line">' +
          icon('Server') +
          ' Demo API · SSH</p><p class="line">' +
          icon('Monitor') +
          ' Demo PC · RDP</p>',
        '导入示例',
        () => {
          let added = 0;
          for (const [name, host, proto] of [
            ['Demo API', 'api.example', 'SSH'],
            ['Demo PC', 'pc.example', 'RDP'],
          ]) {
            if (!rows.some((r) => r.host === host && r.proto === proto)) {
              rows.unshift({
                id: next++,
                name,
                host,
                proto,
                group: 1,
                ms: null,
                age: null,
                user: '',
                port: defaults[proto],
                fav: false,
                note: '导入示例',
                os: devices[proto],
              });
              added++;
            }
          }
          if (refined) opened.add(1);
          changeView(refined ? 'all' : '1');
          toast(added ? '已导入 ' + added + ' 条示例连接' : '示例连接已存在');
        },
      );
    } else
      dialog('导出连接', '<p>模拟导出当前 ' + rows.length + ' 个连接，不会写入磁盘。</p>', '模拟导出', () => {
        toast('模拟导出完成');
      });
  }
  function settings() {
    const modes = ['light', 'dark', 'system'];
    dialog(
      '外观设置',
      '<div>主题' +
        choices(
          ['浅色', '深色', '跟随系统'],
          ['浅色', '深色', '跟随系统'][modes.indexOf(root.dataset.themeMode)],
        ) +
        '</div>' +
        (refined
          ? '<div>对比预览' +
            choices(['原样模拟', '微调版'], root.classList.contains('original') ? '原样模拟' : '微调版') +
            '</div><p class="muted">按 F2 切换两种样式。点击列表名称或双击左侧连接可打开模拟会话。</p>'
          : '<div>列表密度' +
            choices(['标准', '紧凑'], root.classList.contains('compact') ? '紧凑' : '标准') +
            '</div>' +
            '<p class="muted">单击查看详情，双击或按 Enter 打开会话。右键可管理连接。</p>') +
        (document.getElementById('rdp-feedback')
          ? '<a href="#workspace" target="_blank" rel="noopener" class="outline">' +
            icon('AppWindow') +
            '打开原工作区演示</a>'
          : ''),
    );
    const [theme, density] = modal.querySelectorAll('.choices');
    choose(theme, (i) => (root.dataset.themeMode = modes[i]));
    choose(density, (i) => (refined ? compare(!i) : root.classList.toggle('compact', !!i)));
  }
  function findConnection() {
    dialog(
      '搜索连接',
      field('query', '名称、地址、备注', '', 'autofocus placeholder="搜索所有连接"') +
        '<div class="matches"></div>',
    );
    const input = modal.querySelector('input');
    const results = modal.querySelector('.matches');
    const update = () => {
      const q = input.value.trim().toLowerCase();
      const matches = q
        ? rows.filter((r) => [r.name, address(r), r.note].join(' ').toLowerCase().includes(q))
        : recentRows().slice(0, 5);
      results.innerHTML =
        matches
          .map(
            (r) =>
              `<button type="button" data-act="connect:${r.id}">${logo(r)}${cut(r.name)}<small>${cut(address(r))}</small></button>`,
          )
          .join('') || '<p class="muted">暂无匹配连接</p>';
    };
    input.oninput = update;
    update();
    modal.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      results.querySelector('button')?.click();
    };
  }
  root.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    const row = e.target.closest('[data-row]');
    if (!el) {
      if (row && e.detail === 1) pick(Number(row.dataset.row));
      return;
    }
    const [act, param = ''] = el.dataset.act.split(':');
    const id = Number(param),
      r = byId(id);
    const reopen = anchor;
    dismiss();
    switch (act) {
      case 'find':
        findConnection();
        break;
      case 'summary':
        showSummary(!root.classList.contains('show-summary'));
        break;
      case 'tab':
      case 'connect':
        if (modal.open) modal.close();
        go(id);
        break;
      case 'close':
        close(id);
        break;
      case 'sidebar':
        root.classList.toggle('hide-left');
        break;
      case 'view':
        if (refined) {
          view = param;
          list();
          $('.grid').scrollTop = 0;
          break;
        }
        changeView(param);
        break;
      case 'pick':
        if (refined) {
          highlight(id);
          break;
        }
        pick(id);
        break;
      case 'fold': {
        const key = param === '' ? 'fold' : Number.isNaN(id) ? param : id;
        if (opened.has(key)) opened.delete(key);
        else opened.add(key);
        tree();
        $('[data-act="' + el.dataset.act + '"]')?.focus({ preventScroll: true });
        break;
      }
      case 'details':
        if (detail) {
          detail = false;
          drawDetail();
          $('.bar [data-act=details]').setAttribute('aria-pressed', 'false');
          focusRow(selected);
        } else if (visible.length) pick(selected || visible[0].id);
        break;
      case 'new':
        edit();
        break;
      case 'add':
        popup(
          el,
          option('new', 'Plus', '新建连接') +
            option('tab:-1', 'SquareTerminal', '本地终端') +
            '<hr><small>最近连接</small>' +
            rows
              .filter((x) => x.age != null)
              .sort((a, b) => a.age - b.age)
              .slice(0, 5)
              .map((x) => option('connect:' + x.id, 'Server', x.name))
              .join(''),
        );
        break;
      case 'group':
        dialog(
          '新建分组',
          field('name', '分组名称', '', 'required autofocus maxlength="30"'),
          '创建',
          (data) => {
            const name = data.name.trim();
            if (!name || groups.includes(name)) return '请填写不重复的分组名称。';
            groups.push(name);
            if (refined) {
              opened.add(groups.length - 1);
              tree();
              list();
              action('fold', groups.length - 1).scrollIntoView({ block: 'nearest' });
            } else changeView(String(groups.length - 1));
          },
        );
        break;
      case 'edit':
      case 'duplicate':
        edit(id, act === 'duplicate');
        break;
      case 'more':
        context(el, id);
        break;
      case 'fav':
        r.fav = !r.fav;
        tree();
        list();
        if (refined) {
          const target = action('fav', id) || $('[data-row="' + id + '"]') || action('fold', 'fav');
          target.focus({ preventScroll: true });
        } else if (reopen) focusRow(id);
        else $('#mx-detail [data-act^="fav:"]')?.focus({ preventScroll: true });
        toast(r.fav ? '已加入收藏' : '已取消收藏');
        break;
      case 'copy':
        try {
          await navigator.clipboard.writeText(r.host);
          toast('已复制主机地址');
        } catch {
          dialog('复制主机地址', field('host', '请选中并复制地址', r.host, 'readonly'));
          modal.querySelector('input').select();
        }
        break;
      case 'delete':
        dialog(
          '删除连接？',
          '<p>确定删除「' + html(r.name) + '」吗？' + (open(r) ? '对应的模拟会话也将关闭。' : '') + '</p>',
          '删除',
          () => {
            rows = rows.filter((x) => x.id !== id);
            detail = false;
            selected = 0;
            close(id);
            toast('已删除连接');
          },
          true,
        );
        break;
      case 'settings':
        settings();
        break;
      case 'theme':
        popup(
          el,
          ['浅色', '深色', '跟随系统']
            .map((k, i) =>
              option(
                'mode:' + ['light', 'dark', 'system'][i],
                ['Sun', 'Moon', 'Laptop'][i],
                k,
                ['light', 'dark', 'system'][i] === root.dataset.themeMode,
              ),
            )
            .join(''),
        );
        break;
      case 'mode':
        root.dataset.themeMode = param;
        reopen?.focus();
        break;
      case 'sort':
        direction = sort === param ? -direction : 1;
        sort = param;
        list();
        action('sort', param).focus();
        $('.grid').scrollTop = 0;
        break;
      case 'filter':
        filter(el);
        break;
      case 'proto':
      case 'status':
      case 'unfilter':
        if (act === 'proto') protocol = param;
        else if (act === 'status') status = param;
        else protocol = status = '';
        list();
        $('.grid').scrollTop = 0;
        reopen?.focus();
        break;
      case 'reset':
        changeView('all');
        break;
      case 'clear':
        search.value = '';
        search.dispatchEvent(new Event('input'));
        search.focus();
        break;
      case 'reload':
      case 'refresh':
        refresh();
        break;
      case 'clean':
        history.delete(active);
        session();
        break;
      case 'cancel':
        modal.close();
        break;
      case 'import':
      case 'export':
        transfer(act === 'import');
        break;
      case 'max':
        root.classList.toggle('floating');
        break;
      case 'exit':
      case 'min':
        $('#mx-restore').hidden = false;
        $('#mx-restore button').focus();
        break;
      case 'restore':
        $('#mx-restore').hidden = true;
        break;
    }
  });
  root.addEventListener('dblclick', (e) => {
    const item = e.target.closest('#mx-tree .item');
    if (refined && item) go(Number(item.dataset.act.split(':')[1]));
    const row = e.target.closest('[data-row]'),
      splitter = e.target.closest('[data-pane]');
    if (row && !e.target.closest('button')) go(Number(row.dataset.row));
    if (splitter) root.style.removeProperty('--' + splitter.dataset.pane);
  });
  root.addEventListener('auxclick', (e) => {
    const tab = e.target.closest('[data-tab]');
    if (e.button === 1 && Number(tab?.dataset.tab) > 0) close(Number(tab.dataset.tab));
  });
  root.addEventListener('contextmenu', (e) => {
    const el = e.target.closest('[data-row],.item');
    if (el) {
      e.preventDefault();
      const id = Number(el.dataset.row || el.dataset.act.split(':')[1]);
      context(el, id, e);
    }
  });
  search.oninput = () => {
    list();
    $('.grid').scrollTop = 0;
  };
  document.addEventListener('keydown', (e) => {
    if (location.hash !== '#connections' || e.isComposing || modal.open) return;
    if (!$('#mx-restore').hidden) {
      if (e.key === 'Escape') $('#mx-restore').hidden = true;
      return;
    }
    if (refined && e.key === 'F2' && !e.repeat) {
      e.preventDefault();
      dismiss();
      compare(!root.classList.contains('original'));
      return;
    }
    if (refined && e.key === 'Enter' && e.target.matches('#mx-tree .item')) {
      e.preventDefault();
      go(Number(e.target.dataset.act.split(':')[1]));
      return;
    }
    if (e.ctrlKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      dismiss();
      go(0);
      search.focus();
      search.select();
      return;
    }
    if (!menu.hidden) {
      if (e.key === 'Escape') {
        dismiss(true);
        return;
      }
      if (e.key === 'Tab') {
        dismiss();
        return;
      }
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        const items = [...menu.querySelectorAll('button')],
          pos = items.indexOf(document.activeElement);
        items[(pos + items.length + (e.key === 'ArrowDown' ? 1 : -1)) % items.length].focus();
      }
      return;
    }
    const row = e.target.closest('[data-row]');
    if (e.key === 'Escape') {
      if (root.classList.contains('show-summary')) {
        showSummary(false);
        $('[data-act=summary]').focus();
        return;
      }
      if (narrow.matches && !root.classList.contains('hide-left')) {
        root.classList.add('hide-left');
        return;
      }
      if (active) {
        go(0);
        return;
      }
      if (search.value) {
        $('[data-act=clear]').click();
        return;
      }
      if (detail) {
        $('.bar [data-act=details]').click();
        return;
      }
      if (protocol || status) {
        protocol = status = '';
        list();
      }
    }
    if (active) return;
    if (e.target === search && visible.length) {
      if (e.key === 'Enter') go(visible[0].id);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        focusRow(visible[0].id);
      }
    }
    if (row && row === e.target) {
      const id = Number(row.dataset.row);
      if (e.key === 'Enter') go(id);
      if (e.key === ' ') {
        e.preventDefault();
        pick(id);
      }
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        const nextRow = visible[visible.indexOf(byId(id)) + (e.key === 'ArrowDown' ? 1 : -1)];
        if (nextRow) pick(nextRow.id, detail);
      }
    }
    if (e.target.matches('[data-pane]') && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      resize(e.target, e.key === 'ArrowLeft' ? -12 : 12);
    }
  });
  function resize(handle, delta) {
    const left = handle.dataset.pane === 'left';
    const width = handle.parentElement.getBoundingClientRect().width + (left ? delta : -delta);
    root.style.setProperty(
      '--' + handle.dataset.pane,
      Math.min(490, Math.max(left ? 214 : 275, width)) + 'px',
    );
  }
  root.addEventListener('pointerdown', (e) => {
    if (refined && !e.target.closest('.repository-summary,[data-act=summary],dialog')) showSummary(false);
    if (!menu.contains(e.target) && !menu.hidden && e.target.closest('button') !== anchor) dismiss();
    if (narrow.matches && !e.target.closest('.connection-pane,.brand')) root.classList.add('hide-left');
    if (e.button === 1 && e.target.closest('[data-tab]')) e.preventDefault();
    if (!e.target.matches('[data-pane]')) return;
    const handle = e.target;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    let x = e.clientX;
    handle.onpointermove = (ev) => {
      resize(handle, ev.clientX - x);
      x = ev.clientX;
    };
    handle.onlostpointercapture = () => (handle.onpointermove = null);
  });
  root.querySelectorAll('[data-icon]').forEach((el) => {
    if (el.matches('button') && !el.textContent.trim()) el.classList.add('icon-only');
    el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon));
  });
  const placeholder = search.placeholder;
  new ResizeObserver(() => {
    search.placeholder = search.clientWidth < 225 ? '搜索连接' : placeholder;
  }).observe(search);
  const originalTitle = document.title;
  const mode = () => {
    const home = location.hash === '#connections';
    document.title = home ? 'mXterm · 连接工作区' : originalTitle;
    if (home && refined) compare(root.classList.contains('original'));
    document.getElementById('mx-theme').media = home ? 'all' : 'not all';
    if (home) render();
    else {
      dismiss();
      modal.close();
    }
  };
  narrow.addEventListener('change', () => root.classList.toggle('hide-left', narrow.matches));
  root.classList.toggle('hide-left', narrow.matches);
  window.addEventListener('hashchange', mode);
  window.addEventListener('resize', () => dismiss());
  if (!location.hash) location.replace('#connections');
  mode();
})();
