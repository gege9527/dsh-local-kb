/**
 * Browser half of dsh-local-kb: the "知识库" settings section.
 *
 * Registers into `settings.section` (id 'knowledge-base') so the settings
 * dialog's left nav gains a "知识库" entry and the page renders our panel.
 * Zero-build lazy-CJS via window.__ModuleLoader__.load — the DSH browser-half
 * pattern used by client plugins.
 *
 * The page shows:
 *   - KB root location plus two open buttons. Both reuse DSH's OWN native open
 *     capability through `ctx.remote.session.openWorkspacePath`
 *     (reveal = file manager; open with an application id = VSCode), the exact
 *     same Remote the shipped "open in app" controls use. Nothing is reimplemented.
 *   - WebDAV configuration: url / username / password. Credentials are stored
 *     through `ctx.remote.credentials.set` — the same DSH credential service the
 *     Models page uses for API keys ($DSH_HOME/.credentials.yaml, 0600). The
 *     password field never shows a stored value: if a password is configured
 *     the field renders empty with a "enter to change" hint, identical to the
 *     API-key behavior the user asked to match.
 *   - Test link and Sync now buttons, plus a status area. A failed sync renders
 *     a red banner (--dsw-alias-state-error-primary) with the failure time.
 *
 * All Host data travels over the static-plugin JSON routes
 * /api/local-kb/state, /sync, /test-link (registered by index.js).
 */
window.__ModuleLoader__.load({
  id: 'dsh-local-kb',
  factory: function (require) {
    var module = { exports: {} }
    var exports = module.exports

    var NS = 'dsh-local-kb'
    // factory 级共享：settings.section 槽不支持 inject face（slotInject 为空），
    // 所以 remote 在注册时从 ctx 取好，组件直接引用同一个闭包变量。
    var pluginRemote = null
    // toast 定时器放组件外：组件重渲染时会重建函数作用域，放里面会清不掉旧定时器
    var noticeTimer = null
    // 相对路径，与 dsh 自己的页面一致：部署带前缀时也落在同一个 origin 前缀下
    var API_STATE = 'api/local-kb/state'
    var API_SYNC = 'api/local-kb/sync'
    var API_TEST = 'api/local-kb/test-link'
    var API_OVERVIEW = 'api/local-kb/overview'
    var API_DOWNLOAD = 'api/local-kb/download'
    var API_SETTINGS = 'api/local-kb/settings'
    var API_CLEAR = 'api/local-kb/clear'
    var API_RELOCATE = 'api/local-kb/relocate'
    var API_RELOCATE_CHECK = 'api/local-kb/relocate/precheck'

    var CRED_URL = 'dsh_local_kb_webdav_url'
    var CRED_USER = 'dsh_local_kb_webdav_user'
    var CRED_PASSWORD = 'dsh_local_kb_webdav_password'

    function isZh() {
      var lang = (typeof navigator !== 'undefined' && navigator.language) || 'en'
      return lang.indexOf('zh') === 0
    }
    var T = {
      nav: isZh() ? '知识库' : 'Knowledge Base',
      sectionDesc: isZh()
        ? '知识库位置、WebDAV 备份与同步设置。默认不会自动上传，需要你点「上传到云端」。'
        : 'Knowledge base location, WebDAV backup and sync. Nothing uploads automatically by default — use Upload.',
      kbLocation: isZh() ? '知识库位置' : 'Knowledge base location',
      relocate: isZh() ? '更改位置…' : 'Change location…',
      relocateHint: isZh()
        ? '选择一个父目录，知识库会复制到 <父目录>/.local-kb（目录名固定）。旧库不删除，改名保留。'
        : 'Pick a parent folder; the KB is copied to <parent>/.local-kb (fixed name). The old folder is renamed, never deleted.',
      parentDir: isZh() ? '父目录（绝对路径）' : 'Parent folder (absolute path)',
      checkPlan: isZh() ? '检查' : 'Check',
      startMove: isZh() ? '开始迁移' : 'Start',
      cancel: isZh() ? '取消' : 'Cancel',
      confirmRelocate: isZh()
        ? '将把整库复制到新位置并切换。旧库会改名为 .local-kb-old-<时间> 保留，确认无误后请自行删除。继续？'
        : 'The whole KB will be copied and switched. The old folder will be renamed .local-kb-old-<time> and kept — delete it yourself once verified. Continue?',
      relocateOk: isZh() ? '已切换位置' : 'Location changed',
      relocateOkOld: isZh() ? '，旧库保留在 ' : ', old folder kept at ',
      relocateFailed: isZh() ? '迁移失败' : 'Move failed',
      planPrefix: isZh() ? '将创建：' : 'Will create: ',
      moving: isZh() ? '迁移中：' : 'Moving: ',
      phaseCopying: isZh() ? '复制文件' : 'copying files',
      phaseVerifying: isZh() ? '校验文件' : 'verifying',
      phaseSwitching: isZh() ? '切换设置' : 'switching settings',
      phaseRenaming: isZh() ? '旧库改名' : 'renaming old folder',
      openFolder: isZh() ? '打开文件夹' : 'Open Folder',
      opened: isZh() ? '已打开' : 'Opened',
      openFailed: isZh() ? '打开失败' : 'Open failed',
      notInstalled: isZh() ? '插件内置技能缺失（skills/local-kb/SKILL.md 未找到）' : 'Bundled skill missing (skills/local-kb/SKILL.md not found)',
      webdavTitle: isZh() ? 'WebDAV 备份' : 'WebDAV Backup',
      webdavDesc: isZh()
        ? '上传：本地覆盖云端，云端多出的文件删除。下载：云端覆盖本地同名文件，本地多出的保留。两个方向都会先确认。'
        : 'Upload: local overwrites the cloud and extra cloud files are deleted. Download: the cloud overwrites local files and local-only files are kept. Both ask first.',
      url: isZh() ? 'WebDAV 链接' : 'WebDAV URL',
      urlPh: isZh() ? 'https://dav.example.com/kb' : 'https://dav.example.com/kb',
      user: isZh() ? '用户名' : 'Username',
      password: isZh() ? '密码' : 'Password',
      passwordPh: isZh() ? '已设置：输入新密码以修改' : 'Set: type a new password to change',
      passwordEmptyPh: isZh() ? '输入密码' : 'Enter password',
      save: isZh() ? '保存配置' : 'Save',
      saved: isZh() ? '配置已保存' : 'Saved',
      saveFailed: isZh() ? '保存失败：' : 'Save failed: ',
      test: isZh() ? '测试链接' : 'Test Link',
      testing: isZh() ? '测试中…' : 'Testing…',
      syncNow: isZh() ? '上传到云端' : 'Upload',
      syncTimeout: isZh() ? '请求超时（后台可能仍在执行，稍后刷新状态）' : 'Request timed out (may still be running; refresh later)',
      syncFailed: isZh() ? '上传失败（无详情）' : 'Upload failed (no details)',
      downloadFailed: isZh() ? '下载失败（无详情）' : 'Download failed (no details)',
      syncing: isZh() ? '上传中…' : 'Uploading…',
      syncOk: isZh() ? '上传完成' : 'Upload complete',
      download: isZh() ? '从云端下载' : 'Download',
      downloading: isZh() ? '下载中…' : 'Downloading…',
      downloadOk: isZh() ? '下载完成' : 'Download complete',
      confirmUpload: isZh()
        ? '上传会用本地知识库覆盖云端：云端有、本地没有的文件会被删除。确定继续？'
        : 'Upload overwrites the cloud with your local KB: files that exist only in the cloud will be deleted. Continue?',
      confirmDownload: isZh()
        ? '下载会用云端覆盖本地同名文件。本地多出来的文件不会被删除。确定继续？'
        : 'Download overwrites local files with the cloud copies. Files that exist only locally are kept. Continue?',
      remoteDir: isZh() ? '远程根目录' : 'Remote folder',
      remoteDirHint: isZh() ? '远端只写这个目录，默认 local-kb-sync' : 'Only this cloud folder is written; default local-kb-sync',
      autoSync: isZh() ? '自动同步' : 'Auto upload',
      autoSyncHint: isZh()
        ? '默认关闭。打开后每次写入知识库都会自动上传；关闭时需要手动点「上传到云端」。'
        : 'Off by default. When on, every KB write uploads automatically; when off, use Upload manually.',
      clearConfig: isZh() ? '清除配置' : 'Clear',
      confirmClear: isZh()
        ? '清除 WebDAV 地址、账户与密码？本地知识库不受影响。'
        : 'Clear the WebDAV address, account and password? The local KB is untouched.',
      cleared: isZh() ? '配置已清除' : 'Configuration cleared',
      saveFirst: isZh() ? '地址已修改，先点「保存配置」再同步' : 'Address changed — save the configuration first',
      never: isZh() ? '从未同步' : 'Never synced',
      lastOk: isZh() ? '上次同步成功' : 'Last sync succeeded',
      lastFailed: isZh() ? '上次同步失败' : 'Last sync failed',
      // 校验结果（failed/warn）不在设置页展示，故不保留对应文案。
      pushed: isZh() ? '新增/更新 {n} 个文件' : '{n} file(s) pushed',
      aboutTitle: isZh() ? '插件说明' : 'About this plugin',
      aboutAutoClean: isZh()
        ? '插件的后台逻辑（同步、提醒、API 路由）随插件禁用或卸载自动注销，不用手动清理。'
        : 'Background logic (sync, reminders, API routes) is unregistered automatically when the plugin is disabled or removed.',
      aboutManualClean: isZh()
        ? '卸载：在插件目录运行 node install-skill.js --uninstall —— 删除技能副本、AGENTS.md 常驻块、WebDAV 凭据（先备份）、插件设置与同步状态；知识库目录不动，那是你的数据。'
        : 'Uninstall: run node install-skill.js --uninstall in the plugin directory — removes the skill copy, the KB_LOCAL block, WebDAV credentials (backed up first), plugin settings and sync state. The KB folder itself is left alone — it is your data.',
      syncFailedAt: isZh() ? '同步失败（{time}）：{reason}' : 'Sync failed at {time}: {reason}',
      checkPrefix: isZh() ? '知识库体检' : 'KB check',
      checkOk: isZh() ? '通过' : 'passed',
      checkWarn: isZh() ? '有警告' : 'warnings',
      checkFail: isZh() ? '未通过' : 'failed',
      checkNoPython: isZh() ? '未运行（找不到 python3）' : 'not run (python3 not found)',
      checkNever: isZh() ? '尚未校验（写入知识库后自动运行）' : 'not checked yet (runs after a KB write)',
      overviewTitle: isZh() ? '知识库内容' : 'What is in the KB',
      loading: isZh() ? '加载中…' : 'Loading…',
      loadFailed: isZh() ? '状态读取失败：' : 'Failed to load state: ',
      retry: isZh() ? '重试' : 'Retry',
    }

    function fmtTime(iso) {
      if (!iso) return ''
      try {
        var d = new Date(iso)
        var pad = function (n) { return n < 10 ? '0' + n : '' + n }
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
          + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
      } catch (e) { return iso }
    }

    // ---- tiny fetch helpers -------------------------------------------------
    function getJson(url) {
      return fetch(url, { cache: 'no-store' }).then(function (r) {
        // 401 / 404 时服务端回的是 HTML 或空体：直接 r.json() 抛「Unexpected token」，
        // 真正的「未登录 / 路由没注册」被埋掉，页面只剩一个假死。
        if (!r.ok) throw new Error('HTTP ' + r.status)
        return r.json()
      })
    }
    function postJson(url, body, timeoutMs) {
      // 默认 30s：短请求（测试链接、保存设置）不能永久转圈。
      // 长任务传 0 —— 服务端不感知客户端取消，abort 只让用户看到「失败」，
      // 后台其实还在传（还会把状态记成 ok），下一次点击又与它并发。
      var limit = typeof timeoutMs === 'number' ? timeoutMs : 30000
      var controller = typeof AbortController !== 'undefined' && limit > 0 ? new AbortController() : null
      var timer = controller ? setTimeout(function () { controller.abort() }, limit) : null
      return fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
        signal: controller ? controller.signal : undefined,
      }).then(function (r) {
        // 非 2xx 时给出可读错误：路由不存在会 404，鉴权失败会 401，别再当成 JSON 解析错误
        return r.text().then(function (text) {
          var data = null
          try { data = text ? JSON.parse(text) : null } catch (e) { data = null }
          if (!r.ok) {
            var reason = data && (data.reason || data.error) ? (data.reason || data.error) : text.slice(0, 120)
            throw new Error('HTTP ' + r.status + (reason ? '：' + reason : ''))
          }
          return data
        })
      }).finally(function () { if (timer) clearTimeout(timer) })
    }

    // 长任务（上传 / 下载 / 迁移）：不带前端超时，等它真的结束。
    function postJsonLong(url, body) {
      return postJson(url, body, 0)
    }

    /* =====================================================================
     * Section component
     * =================================================================== */
    function KnowledgeBaseSection(props) {
      var React = require('react')
      var h = React.createElement
      var useState = React.useState
      var useEffect = React.useEffect
      // 打开能力：官方 open-in-app 通道（web 部署内置、已验证）。
      //  - 应用列表：GET /open-in-app/apps（返回安装的应用 id 目录）
      //  - 打开目录：POST /open-in-app/open { app, path }（path 必须绝对目录路径）
      //  - 应用名/图标：通过 /open-in-app/icon/<id> 与 APPLICATIONS 目录映射。
      // 凭据仍走 remote.credentials（describe/set 在渲染期现取）。
      function currentRemote() {
        // inject 后 apply 阶段已捕获 pluginRemote（proxy 已可访问）。防御性再验一次。
        return pluginRemote
      }
      function describeCredential(ref) {
        var remote = currentRemote()
        if (!remote || !remote.credentials || typeof remote.credentials.describe !== 'function') return Promise.resolve(null)
        return remote.credentials.describe([ref]).then(function (r) { return r.ok ? (r.value || {})[ref] : null }).catch(function () { return null })
      }
      function setCredential(ref, value) {
        var remote = currentRemote()
        if (!remote || !remote.credentials || typeof remote.credentials.set !== 'function') return Promise.reject(new Error('credentials service unavailable'))
        // 官方 models/operations.ts：set 后必须检查 response.ok，失败抛错，不能静默吞
        return remote.credentials.set(ref, value).then(function (r) {
          if (r && r.ok) return r
          var msg = r && r.error && r.error.message ? r.error.message : 'credential set failed'
          throw new Error(msg)
        })
      }
      function openKbRoot() {
        // 官方 open-in-app/open：用默认应用打开知识库目录（document-relative 路径）
        if (!info || !info.kbRoot) return
        // app id 由 DSH catalog 按平台解析：Win 没有 finder 条目，硬编码会直接失败。
        var opener = typeof navigator !== 'undefined' && /win/i.test(navigator.platform) ? 'explorer' : 'finder'
        fetch('open-in-app/open', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ app: opener, path: info.kbRoot }),
        }).then(function (r) {
          if (r.ok) { showNotice('ok', T.opened); return }
          // 4xx 带 {code,message}：把原因显示出来，别只弹「打开失败」。
          return r.text().then(function (body) {
            var reason = ''
            try { var data = JSON.parse(body); reason = (data && (data.message || data.code)) || '' } catch (e) { reason = '' }
            showNotice('error', T.openFailed + (reason ? '：' + reason : ''))
          })
        }).catch(function (e) { showNotice('error', T.openFailed + (e && e.message ? '：' + e.message : '')) })
      }

      var [info, setInfo] = useState(null)
      var [loadError, setLoadError] = useState('')   // 401 / 路由缺失时不能永远停在「加载中…」
      var [url, setUrl] = useState('')
      var [user, setUser] = useState('')
      var [pw, setPw] = useState('')
      var [pwConfigured, setPwConfigured] = useState(false)
      var [urlConfigured, setUrlConfigured] = useState(false)
      var [busy, setBusy] = useState('')      // '' | 'test' | 'sync' | 'save'
      var [notice, setNotice] = useState(null) // 瞬态 toast：{ kind, text }，自动消失
      function showNotice(kind, text) {
        setNotice({ kind: kind, text: text })
        if (noticeTimer !== null) clearTimeout(noticeTimer)
        noticeTimer = setTimeout(function () { clearNotice(); noticeTimer = null }, 3000)
      }
      function clearNotice() {
        if (noticeTimer !== null) { clearTimeout(noticeTimer); noticeTimer = null }
        setNotice(null)
      }
      var [syncState, setSyncState] = useState({})
      var [overview, setOverview] = useState(null)
      var [remoteDir, setRemoteDir] = useState('local-kb-sync')
      var [autoSync, setAutoSync] = useState(false)
      // 改位置：父目录输入、预检结果、阶段进度
      var [relocating, setRelocating] = useState(false)
      var [relocateParent, setRelocateParent] = useState('')
      var [relocatePlan, setRelocatePlan] = useState(null)
      var [relocateBusy, setRelocateBusy] = useState('')
      var [relocateError, setRelocateError] = useState('')
      var [relocatePhase, setRelocatePhase] = useState(null)

      function fmtBytes(n) {
        if (!n || n < 1024) return (n || 0) + ' B'
        var kb = n / 1024
        if (kb < 1024) return kb.toFixed(1) + ' KB'
        return (kb / 1024).toFixed(1) + ' MB'
      }
      var PHASE_TEXT = {
        copying: T.phaseCopying,
        verifying: T.phaseVerifying,
        switching: T.phaseSwitching,
        renaming: T.phaseRenaming,
      }

      function checkRelocate() {
        var parent = relocateParent.trim()
        if (!parent) { setRelocateError(T.parentDir); return }
        setRelocateBusy('check')
        setRelocateError('')
        postJson(API_RELOCATE_CHECK, { parent: parent }).then(function (r) {
          setRelocatePlan(r || null)
          if (!r || !r.ok) setRelocateError(((r && r.blockers) || []).join('；') || T.relocateFailed)
        }).catch(function (e) {
          setRelocateError(e && e.message ? e.message : String(e))
        }).finally(function () { setRelocateBusy('') })
      }

      function startRelocate() {
        var parent = relocateParent.trim()
        if (!parent || !relocatePlan || !relocatePlan.ok) return
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(T.confirmRelocate)) return
        setRelocateBusy('move')
        setRelocateError('')
        // 复制整库 + 双份 sha256 校验可能几分钟：不带前端超时（服务端也不感知取消）。
        postJsonLong(API_RELOCATE, { parent: parent }).then(function (r) {
          if (r && r.ok) {
            showNotice('ok', T.relocateOk + (r.legacyDir ? T.relocateOkOld + r.legacyDir : ''))
            setRelocating(false)
            setRelocateParent('')
            setRelocatePlan(null)
            setRelocatePhase(null)
            return refreshState()
          }
          var blockers = (r && r.blockers) || []
          setRelocateError(blockers.join('；') || (r && (r.reason || r.code)) || T.relocateFailed)
        }).catch(function (e) {
          setRelocateError(e && e.message ? e.message : String(e))
        }).finally(function () { setRelocateBusy('') })
      }

      function refreshState() {
        return getJson(API_STATE).then(function (data) {
          if (data && data.kbRoot) {
            setInfo(data); setSyncState(data.state || {})
            // host 回显已存凭据：URL/用户名回填（密码永不回显，describe 不返回值）
            if (typeof data.webdavUrl === 'string' && data.webdavUrl !== '') setUrl(data.webdavUrl)
            if (typeof data.webdavUser === 'string' && data.webdavUser !== '') setUser(data.webdavUser)
            if (data.settings) {
              setRemoteDir(data.settings.remoteDir || 'local-kb-sync')
              setAutoSync(data.settings.autoSync === true)
            }
          }
          setLoadError('')
          return data
        }).catch(function (e) {
          // 静默降级的代价是页面永远显示「加载中…」，用户以为插件坏了。
          setLoadError(e && e.message ? e.message : String(e))
        })
      }

      function loadCredentials() {
        // describe 只报 configured 不返回值。已配置：URL/用户名回填可见（用户知道配过），
        // 密码留空 + placeholder 提示「输入新密码以修改」。
        describeCredential(CRED_PASSWORD).then(function (p) { setPwConfigured(!!(p && p.configured)) })
        describeCredential(CRED_URL).then(function (u) {
          if (u && u.configured) setUrlConfigured(true)
        })
      }

      // 迁移中轮询阶段：后端把 phase 写进同步状态，这里只读。
      useEffect(function () {
        if (relocateBusy !== 'move') return
        var timer = setInterval(function () {
          getJson(API_STATE).then(function (d) {
            if (d && d.state && d.state.relocatePhase) setRelocatePhase(d.state.relocatePhase)
          }).catch(function () { /* 轮询失败忽略，不打扰迁移 */ })
        }, 800)
        return function () { clearInterval(timer) }
      }, [relocateBusy])

      useEffect(function () {
        // 状态持久化在 host 的 .kb-sync-state.json：打开设置页拉一次即最新，
        // 无需轮询。操作（保存/测试/同步）后各自 refreshState()。
        refreshState()
        loadCredentials()
        // 只读快照：项目清单、记忆条数、索引行数、文档数。不读任何文档正文。
        getJson(API_OVERVIEW).then(function (data) {
          if (data && data.ok) setOverview(data)
        }).catch(function () { /* 读不到就不显示这一块 */ })
      }, [])

      function saveConfig() {
        setBusy('save')
        clearNotice()
        var urlVal = url.trim()
        var chain = Promise.resolve()
        if (urlVal) chain = chain.then(function () { return setCredential(CRED_URL, urlVal) })
        if (user.trim()) chain = chain.then(function () { return setCredential(CRED_USER, user.trim()) })
        if (pw) chain = chain.then(function () { return setCredential(CRED_PASSWORD, pw) })
        chain = chain.then(function () {
          return postJson(API_SETTINGS, { remoteDir: remoteDir, autoSync: autoSync })
        })
        chain.then(function () {
          showNotice('ok', T.saved)
          // 仅清空密码框（安全：密码不回显）；URL/用户名保留 —— 用户能看出已配置。
          setPw('')
          loadCredentials()
          return refreshState()
        }).catch(function (e) {
          // set 失败（response.ok=false 已转 throw）—— 必须如实报错，不能再显示成功
          showNotice('error', T.saveFailed + (e && e.message ? e.message : String(e)))
        }).finally(function () { setBusy('') })
      }

      // 清除配置：清空三个凭据并把服务商恢复默认，本地知识库不动。
      function clearConfig() {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(T.confirmClear)) return
        setBusy('clear')
        clearNotice()
        postJson(API_CLEAR, {}).then(function (r) {
          if (r && r.ok) {
            setUrl('')
            setUser('')
            setPw('')
            setUrlConfigured(false)
            setPwConfigured(false)
            setRemoteDir((r.settings && r.settings.remoteDir) || 'local-kb-sync')
            setAutoSync(!r.settings || r.settings.autoSync !== false)
            showNotice('ok', T.cleared)
          } else {
            showNotice('error', (r && r.reason) || T.cleared)
          }
          refreshState()
        }).catch(function (e) {
          showNotice('error', e && e.message ? e.message : String(e))
        }).finally(function () { setBusy('') })
      }

      function doTest() {
        setBusy('test')
        clearNotice()
        postJson(API_TEST, { url: url.trim(), user: user.trim(), password: pw }).then(function (r) {
          if (r && r.ok) showNotice('ok', (r.reason || T.test) )
          else showNotice('error', (r && r.reason) || T.test )
        }).catch(function (e) {
          showNotice('error', e && e.message ? e.message : String(e) )
        }).finally(function () { setBusy('') })
      }

      // 表单里改了地址却没保存时，上传/下载用的还是旧地址 —— 先拦一下，别让人以为生效了。
      function hasUnsavedUrl() {
        var stored = (info && info.webdavUrl) || ''
        var typed = url.trim()
        return typed !== '' && typed !== stored
      }

      // 上传：本地覆盖云端（远端多出的删除）。覆盖是破坏性操作，先让用户确认。
      function doUpload() {
        if (hasUnsavedUrl()) { showNotice('error', T.saveFirst); return }
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(T.confirmUpload)) return
        setBusy('sync')
        clearNotice()
        postJsonLong(API_SYNC, {}).then(function (r) {
          if (r && r.ok) {
            var extra = []
            if (r.pushed > 0) extra.push(T.pushed.replace('{n}', r.pushed))
            if (r.deleted > 0) extra.push((isZh() ? '远端删除 ' + r.deleted + ' 个' : r.deleted + ' deleted'))
            if (r.failedDeletes > 0) extra.push((isZh() ? r.failedDeletes + ' 个删除失败' : r.failedDeletes + ' delete failures'))
            showNotice('ok', T.syncOk + (extra.length ? '（' + extra.join('，') + '）' : ''))
          } else {
            showNotice('error', (r && (r.reason || r.lastError)) || T.syncFailed)
          }
          if (r) setSyncState(r.state || {})
          refreshState()
        }).catch(function (e) {
          var msg = e && e.message ? e.message : String(e)
          if (e && e.name === 'AbortError') msg = T.syncTimeout
          showNotice('error', msg)
        }).finally(function () { setBusy('') })
      }

      // 下载：云端覆盖本地同名文件；本地多出的保留（插件不删本地内容）。
      function doDownload() {
        if (hasUnsavedUrl()) { showNotice('error', T.saveFirst); return }
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(T.confirmDownload)) return
        setBusy('download')
        clearNotice()
        postJsonLong(API_DOWNLOAD, {}).then(function (r) {
          if (r && r.ok) {
            showNotice('ok', T.downloadOk + (r.written ? '（' + (isZh() ? '覆盖 ' + r.written + ' 个文件' : r.written + ' files') + '）' : ''))
          } else {
            var reason = (r && r.reason) || (r && r.failed && r.failed.length ? (isZh() ? r.failed.length + ' 个文件失败' : r.failed.length + ' failed') : '')
            showNotice('error', reason || T.downloadFailed)
          }
          refreshState()
        }).catch(function (e) {
          showNotice('error', e && e.message ? e.message : String(e))
        }).finally(function () { setBusy('') })
      }

      // ---- styles (scoped) ----
      var css = [
        // 布局
        '.dsh-lkb-section{display:flex;flex-direction:column;gap:20px;padding:4px 2px 16px;color:var(--dsw-alias-label-primary)}',
        '.dsh-lkb-desc{font-size:12px;color:var(--dsw-alias-label-secondary);margin:0;line-height:1.6}',
        // 卡片：与设置页 section 同源 —— 无独立卡片背景，只有字段分隔线（官方 settings-form 风格）
        '.dsh-lkb-card{display:flex;flex-direction:column;gap:12px}',
        '.dsh-lkb-split{border-bottom:.5px solid var(--dsw-alias-border-l2);padding-bottom:16px}',
        '.dsh-lkb-label{font-size:12px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-secondary);margin:0}',
        '.dsh-lkb-pathrow{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
        '.dsh-lkb-path{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--dsw-alias-label-primary);word-break:break-all;flex:1;min-width:120px}',
        // 字段：官方 settings-models 字段布局（fieldLabel 12px label-secondary）
        '.dsh-lkb-field{display:flex;flex-direction:column;gap:6px;padding:12px 0}',
        '.dsh-lkb-field + .dsh-lkb-field{border-top:.5px solid var(--dsw-alias-border-l2)}',
        // 输入框：官方 settings-models .input（32px / 0.5px l4 / radius-md / bg-layer-1 / focus business / 14px 字）
        '.dsh-lkb-input{box-sizing:border-box;width:100%;height:32px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);font:inherit;font-size:14px;line-height:22px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}',
        '.dsh-lkb-input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary)}',
        '.dsh-lkb-input::placeholder{color:var(--dsw-alias-label-dimmed)}',
        '.dsh-lkb-input:disabled{opacity:.6;cursor:default}',
        // 按钮：官方 Button 组件 token（primary/ghost/outline），无白底
        '.dsh-lkb-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;border:none;border-radius:var(--dsw-radius-sm);cursor:pointer;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);background:transparent;padding:0 10px;height:28px}',
        '.dsh-lkb-btn:disabled{cursor:not-allowed;opacity:.4}',
        '.dsh-lkb-btn-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}',
        '.dsh-lkb-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}',
        '.dsh-lkb-btn-ghost{background:transparent;color:var(--dsw-alias-label-primary)}',
        '.dsh-lkb-btn-ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
        '.dsh-lkb-btn-ghost:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}',
        '.dsh-lkb-btn-outline{border:.5px solid var(--dsw-alias-border-l3);background:transparent}',
        '.dsh-lkb-btn-outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
        '.dsh-lkb-btn-danger{color:var(--dsw-alias-state-error-primary);border:.5px solid var(--dsw-alias-border-l3);background:transparent}',
        '.dsh-lkb-btn-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
        // split 打开按钮：outline 款，无白底
        // 操作行
        '.dsh-lkb-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
        // 提示/横幅
        // toast：瞬态浮层（3s 自动消失，不占正文布局）
        '.dsh-lkb-toast{position:fixed;top:16px;right:16px;z-index:9999;max-width:320px;padding:8px 12px;border-radius:var(--dsw-radius-md);font-size:12px;line-height:1.5;box-shadow:0 8px 24px rgba(0,0,0,.16);animation:dshLkbToastIn .18s ease-out}',
        '.dsh-lkb-toast-ok{background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);border:.5px solid var(--dsw-alias-border-l3)}',
        '.dsh-lkb-toast-error{background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-state-error-primary);border:.5px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent)}',
        '@keyframes dshLkbToastIn{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}',
        // 状态行
        '.dsh-lkb-status{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--dsw-alias-label-secondary)}',
        '.dsh-lkb-status-fail{color:var(--dsw-alias-state-error-primary);font-weight:500}',
        '.dsh-lkb-status-warn{color:var(--dsw-alias-state-warn-primary);font-weight:500}',
        '.dsh-lkb-status-ok{color:var(--dsw-alias-state-success-primary)}',
        '.dsh-lkb-checkrow{display:flex;align-items:center;gap:8px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);cursor:pointer}',
        '.dsh-lkb-switch{width:16px;height:16px;flex:none;accent-color:var(--dsw-alias-label-primary);cursor:pointer}'
      ].join('\n')

      // 构造 inputs
      var urlInput = h('input', {
        className: 'dsh-lkb-input', type: 'text', value: url, placeholder: T.urlPh,
        onChange: function (e) { setUrl(e.target.value) }
      })
      var userInput = h('input', {
        className: 'dsh-lkb-input', type: 'text', value: user, placeholder: T.user,
        onChange: function (e) { setUser(e.target.value) }
      })
      var pwInput = h('input', {
        className: 'dsh-lkb-input', type: 'password', value: pw, autoComplete: 'new-password',
        placeholder: pwConfigured ? T.passwordPh : T.passwordEmptyPh,
        onChange: function (e) { setPw(e.target.value) }
      })

      var remoteDirInput = h('input', {
        className: 'dsh-lkb-input', type: 'text', value: remoteDir, placeholder: 'local-kb-sync',
        onChange: function (e) { setRemoteDir(e.target.value) }
      })

      // 开关即时生效：不必点保存，避免「看起来关了其实没关」。
      var autoSyncInput = h('input', {
        type: 'checkbox', className: 'dsh-lkb-switch', checked: autoSync,
        onChange: function (e) {
          var next = e.target.checked
          setAutoSync(next)
          // 只提交 autoSync：把「还没点保存」的 remoteDir 一起落盘，会把半截目录名写进设置，
          // 下次上传推到错误目录。remoteDir 只由 saveConfig 负责。
          postJson(API_SETTINGS, { autoSync: next })
            .then(function (r) {
              if (r && r.settings) setAutoSync(r.settings.autoSync === true)
            })
            .catch(function (err) {
              // 没存上要让人知道，不能默默回弹
              setAutoSync(!next)
              showNotice('error', (err && err.message) || T.saveFailed)
            })
        }
      })

      // 状态条：只显示同步状态。校验结果（failed/warn）属于知识库内容质量，不在设置页提示。
      var lastStatus = syncState && syncState.lastSyncStatus
      // 状态区：始终显示最新状态 —— 失败红色，成功绿色带时间，从未同步才灰。
      var line = null
      if (lastStatus === 'failed' && syncState.lastSyncAt) {
        line = { text: T.syncFailedAt.replace('{time}', fmtTime(syncState.lastSyncAt)).replace('{reason}', syncState.lastError || ''), cls: 'dsh-lkb-status-fail' }
      } else if (lastStatus === 'ok' && syncState.lastSyncAt) {
        line = { text: T.lastOk + '（' + fmtTime(syncState.lastSyncAt) + '）', cls: 'dsh-lkb-status-ok' }
      }
      // 体检结果：kb-check.py --json 的统计与前几条警告。只读展示，删除/修复由用户决定。
      var stats = syncState && syncState.lastCheckStats
      var checkStatus = syncState && syncState.lastCheckStatus
      var checkLine = null
      if (checkStatus) {
        var checkLabel = checkStatus === 'ok' ? T.checkOk
          : checkStatus === 'warn' ? T.checkWarn
            : checkStatus === 'no-python' ? T.checkNoPython
              : T.checkFail
        var checkDetail = stats
          ? '（' + (isZh() ? '记忆 ' + stats.memories + ' 条 / 文档 ' + stats.docs + ' 个' : stats.memories + ' notes / ' + stats.docs + ' docs') + '）'
          : ''
        var checkCls = checkStatus === 'ok' ? 'dsh-lkb-status-ok'
          : checkStatus === 'warn' || checkStatus === 'no-python' ? 'dsh-lkb-status-warn'
            : 'dsh-lkb-status-fail'
        checkLine = h('span', { className: checkCls },
          T.checkPrefix + '：' + checkLabel + checkDetail + (syncState.lastCheckAt ? ' · ' + fmtTime(syncState.lastCheckAt) : ''))
      }
      var warnList = (syncState && syncState.lastCheckWarns) || []
      var warnEls = warnList.slice(0, 3).map(function (w, i) {
        return h('span', { key: 'w' + i, className: 'dsh-lkb-status-warn' }, '· ' + w)
      })
      var statusEl = h('div', { className: 'dsh-lkb-status' },
        line ? h('span', { className: line.cls }, line.text)
          : h('span', null, T.never),
        checkLine || h('span', null, T.checkNever),
        warnEls.length > 0 ? warnEls : null)

      // 知识库概览：只报规模，明细看注入的地图与记忆索引
      var overviewCard = null
      if (overview) {
        var unregistered = overview.projects.filter(function (x) { return x.pathState === 'unregistered' }).length
        var stalePaths = overview.projects.filter(function (x) { return x.pathState === 'stale' }).length
        var summary = overview.projects.length + ' 个项目 · ' + overview.docs + ' 个文档'
        if (unregistered > 0) summary += ' · ' + unregistered + ' 个未登记路径'
        if (stalePaths > 0) summary += ' · ' + stalePaths + ' 个路径失效'
        overviewCard = h('div', { className: 'dsh-lkb-card' },
          h('div', { className: 'dsh-lkb-label' }, T.overviewTitle),
          h('p', { className: 'dsh-lkb-desc' }, summary))
      }

      var noticeEl = notice ? h('div', { className: 'dsh-lkb-toast dsh-lkb-toast-' + (notice.kind === 'error' ? 'error' : 'ok'), role: 'status' },
        notice.text) : null

      return h(React.Fragment, null,
        h('style', { dangerouslySetInnerHTML: { __html: css } }),
        h('div', { className: 'dsh-lkb-section' },
          h('p', { className: 'dsh-lkb-desc' }, T.sectionDesc),

          // 知识库内容（只读）：项目、记忆条数、索引行数、文档数
          overviewCard,

          // 插件说明（关于本插件：卸载行为与手动清理指引）
          h('div', { className: 'dsh-lkb-card' },
            h('div', { className: 'dsh-lkb-label' }, T.aboutTitle),
            h('p', { className: 'dsh-lkb-desc' }, T.aboutAutoClean),
            h('p', { className: 'dsh-lkb-desc' }, T.aboutManualClean)),

          // 位置卡：当前路径 + 打开；下面是「更改位置」的展开区
          h('div', { className: 'dsh-lkb-card' },
            h('div', { className: 'dsh-lkb-label' }, T.kbLocation),
            h('div', { className: 'dsh-lkb-pathrow' },
              h('span', { className: 'dsh-lkb-path' }, info ? info.kbRoot : (loadError ? T.loadFailed + loadError : T.loading)),
              loadError && !info
                ? h('button', {
                    type: 'button',
                    className: 'dsh-lkb-btn dsh-lkb-btn-outline',
                    onClick: function () { setLoadError(''); refreshState() },
                  }, T.retry)
                : h('button', { type: 'button', className: 'dsh-lkb-btn dsh-lkb-btn-outline', onClick: openKbRoot, disabled: !info }, T.openFolder)
            ),
            !info || info.installed ? null : h('p', { className: 'dsh-lkb-desc' }, T.notInstalled),

            relocating ? null : h('div', { className: 'dsh-lkb-row' },
              h('button', {
                type: 'button',
                className: 'dsh-lkb-btn dsh-lkb-btn-outline',
                onClick: function () {
                  setRelocating(true)
                  setRelocatePlan(null)
                  setRelocateError('')
                },
              }, T.relocate)),

            relocating ? h('div', null,
              h('p', { className: 'dsh-lkb-desc' }, T.relocateHint),
              h('div', { className: 'dsh-lkb-field' },
                h('label', { className: 'dsh-lkb-label' }, T.parentDir),
                h('input', {
                  type: 'text',
                  className: 'dsh-lkb-input',
                  value: relocateParent,
                  placeholder: '/data',
                  spellCheck: false,
                  onChange: function (e) { setRelocateParent(e.target.value); setRelocatePlan(null); setRelocateError('') },
                  disabled: relocateBusy === 'move',
                })),
              relocatePlan ? h('p', { className: relocatePlan.ok ? 'dsh-lkb-desc' : 'dsh-lkb-status-fail' },
                relocatePlan.ok
                  ? T.planPrefix + relocatePlan.target + ' · ' + relocatePlan.plan.files +
                    (isZh() ? ' 个文件 / ' : ' files / ') + fmtBytes(relocatePlan.plan.bytes)
                  : (relocatePlan.blockers || []).join('；')) : null,
              relocateError ? h('p', { className: 'dsh-lkb-status-fail' }, relocateError) : null,
              relocateBusy === 'move'
                ? h('p', { className: 'dsh-lkb-desc' }, T.moving + (PHASE_TEXT[relocatePhase] || '…'))
                : null,
              h('div', { className: 'dsh-lkb-row' },
                h('button', {
                  type: 'button',
                  className: 'dsh-lkb-btn dsh-lkb-btn-ghost',
                  onClick: checkRelocate,
                  disabled: busy !== '' || relocateBusy !== '' || !relocateParent.trim(),
                }, relocateBusy === 'check' ? '…' : T.checkPlan),
                h('button', {
                  type: 'button',
                  className: 'dsh-lkb-btn dsh-lkb-btn-primary',
                  onClick: startRelocate,
                  disabled: busy !== '' || relocateBusy !== '' || !relocatePlan || !relocatePlan.ok,
                }, relocateBusy === 'move' ? '…' : T.startMove),
                h('button', {
                  type: 'button',
                  className: 'dsh-lkb-btn dsh-lkb-btn-ghost',
                  onClick: function () {
                    setRelocating(false)
                    setRelocatePlan(null)
                    setRelocateError('')
                  },
                  disabled: relocateBusy === 'move',
                }, T.cancel)
              )
            ) : null),

          // WebDAV 配置
          h('div', { className: 'dsh-lkb-card' },
            h('div', { className: 'dsh-lkb-label' }, T.webdavTitle),
            h('p', { className: 'dsh-lkb-desc' }, T.webdavDesc),
            h('div', { className: 'dsh-lkb-field' }, h('label', { className: 'dsh-lkb-label' }, T.url), urlInput),
            h('div', { className: 'dsh-lkb-field' }, h('label', { className: 'dsh-lkb-label' }, T.user), userInput),
            h('div', { className: 'dsh-lkb-field' }, h('label', { className: 'dsh-lkb-label' }, T.password), pwInput),
            h('div', { className: 'dsh-lkb-field' },
              h('label', { className: 'dsh-lkb-label' }, T.remoteDir), remoteDirInput,
              h('p', { className: 'dsh-lkb-desc' }, T.remoteDirHint)),
            h('div', { className: 'dsh-lkb-field' },
              h('label', { className: 'dsh-lkb-label' }, T.autoSync),
              h('label', { className: 'dsh-lkb-checkrow' }, autoSyncInput, h('span', null, T.autoSyncHint))),
            h('div', { className: 'dsh-lkb-row' },
              h('button', { type: 'button', className: 'dsh-lkb-btn dsh-lkb-btn-primary', onClick: saveConfig, disabled: busy !== '' }, busy === 'save' ? '…' : T.save),
              h('button', { type: 'button', className: 'dsh-lkb-btn dsh-lkb-btn-ghost', onClick: doTest, disabled: busy !== '' }, busy === 'test' ? T.testing : T.test),
              h('button', { type: 'button', className: 'dsh-lkb-btn dsh-lkb-btn-ghost', onClick: clearConfig, disabled: busy !== '' }, busy === 'clear' ? '…' : T.clearConfig)),
            h('div', { className: 'dsh-lkb-row' },
              h('button', { type: 'button', className: 'dsh-lkb-btn dsh-lkb-btn-primary', onClick: doUpload, disabled: busy !== '' || relocateBusy !== '' }, busy === 'sync' ? T.syncing : T.syncNow),
              h('button', { type: 'button', className: 'dsh-lkb-btn dsh-lkb-btn-ghost', onClick: doDownload, disabled: busy !== '' || relocateBusy !== '' }, busy === 'download' ? T.downloading : T.download)),
            statusEl,
            noticeEl)
        )
      )
    }

    // Register the settings section. `settings.section` owner props only carry
    // `close`; all page data travels through the inject face bound here from the
    // plugin's own context (credentials + native open — the same Remote the
    // shipped "open in app" controls use).
    function registerSection(ctx) {
      // inject 声明了 'remote' / 'remote.credentials'，这里 ctx.remote 可直接访问
      // （不会再被 Proxy 拦截）。捕获到闭包，组件直接引用，不再每次现取。
      try {
        // inject 声明了 'remote'：ctx.remote 直接属性访问（不走 ctx.get 的 Proxy 拦截）。
        pluginRemote = ctx.remote || null
        if (pluginRemote && pluginRemote.credentials) {
        }
      } catch (e) { pluginRemote = null }
      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register({
          name: 'settings.section',
          id: 'knowledge-base',
          order: 30,
          label: function () { return isZh() ? T.nav : 'Knowledge Base' },
        }, KnowledgeBaseSection)
      })
    }

    return {
      // settings.section 渲染期要访问 remote 命名空间；Proxy 无 inject 声明会拒访
      // （cannot get property "remote.credentials" without inject）—— 与官方
      // ui-open-in-app 的 `export const inject = ['remote', 'remote.session']` 同理。
      inject: ['slots', 'remote', 'remote.credentials'],
      apply: function (ctx) {
        registerSection(ctx)
      },
    }
  },
})
