const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

// Resolve the executable before selecting a project's working directory. Windows
// otherwise searches the current directory for codex.exe before searching PATH.
function findCodex() {
  const windows = process.platform === 'win32';
  const names = windows ? ['codex.exe'] : ['codex'];
  const dirs = (process.env.PATH || '').split(path.delimiter).map(s => s.replace(/^"|"$/g, ''))
    .filter(dir => path.isAbsolute(dir));
  if (windows) {
    // A desktop-bundled CLI can authenticate on its own but may require the
    // parent app to provision command execution. Prefer a standalone tool.
    const cpu = os.arch() === 'arm64' ? 'arm64' : 'x64';
    const triple = (cpu === 'arm64' ? 'aarch64' : 'x86_64') + '-pc-windows-msvc';
    const packageName = 'codex-win32-' + cpu;
    const moduleRoots = [];
    if (process.env.LOCALAPPDATA) moduleRoots.push(path.join(process.env.LOCALAPPDATA,'KanshanDesk','tools','codex-cli','node_modules'));
    if (process.env.APPDATA) moduleRoots.push(path.join(process.env.APPDATA,'npm','node_modules'));
    moduleRoots.push(...dirs.map(bin => path.join(bin,'node_modules')));
    const standalone = [];
    for (const root of moduleRoots) {
      const codex = path.join(root,'@openai','codex');
      for (const folder of [path.join(root,'@openai',packageName),path.join(codex,'node_modules','@openai',packageName),codex]) {
        for (const sub of ['bin','codex']) standalone.push(path.join(folder,'vendor',triple,sub));
      }
    }
    dirs.unshift(...standalone);
    const appDir = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'WindowsApps');
    try {
      const bundles = fs.readdirSync(appDir).filter(n => /^OpenAI\.Codex_[\d.]+_(?:x64|arm64)__2p2nqsd0c76g0$/i.test(n));
      bundles.sort((a,b) => b.localeCompare(a, 'en', {numeric:true}));
      dirs.push(...bundles.map(n => path.join(appDir, n, 'app', 'resources')));
    } catch { /* Store package enumeration is unavailable in some installations. */ }
  }
  for (const dir of dirs) for (const name of names) {
    const file = path.join(dir, name);
    try {
      if (fs.statSync(file).isFile()) {
        fs.accessSync(file, windows ? fs.constants.F_OK : fs.constants.X_OK);
        return file;
      }
    } catch { /* Continue to the next installed binary. */ }
  }
  throw new Error('未找到 Codex CLI。请在原生 Codex 安装命令行工具并确认 codex 可用，随后重开看山。');
}

function rpcProblem(message) {
  if (/runtime provisioning service is unavailable/i.test(message)) return 'Codex 的本机命令运行环境尚未就绪。可在工作台检查本机连接。';
  if (/auth|login|sign.?in|unauthoriz|401|api.?key/i.test(message)) return 'Codex 需要登录或更新凭据，请在原生 Codex 完成后再试。';
  if (/quota|usage.limit|429|rate.limit/i.test(message)) return 'Codex 当前额度或请求频率受限，请在原生 Codex 查看。';
  if (/sandbox|permission|approval|access.denied|拒绝访问|policy/i.test(message)) return 'Codex 当前权限或策略阻止了执行，请在原生 Codex 查看。';
  if (/thread.*(not found|missing)|no rollout|no session found/i.test(message)) return 'Codex 找不到原会话，可新建任务重新开始。';
  if (/unrecognized|unknown (field|method)|invalid (request|params)|method not found/i.test(message)) return '本机 Codex 的协议或配置不兼容，请更新 Codex CLI 后重试。';
  if (/network|reconnect|timed? ?out|timeout|ECONN|ENOTFOUND|DNS|error sending request|connection (?:refused|reset|closed)|(?:http|stream)ConnectionFailed|streamDisconnected|stream disconnected/i.test(message))
    return 'Codex 与模型服务的连接中断。网络恢复后，可以在这个任务中继续。';
  return 'Codex 请求失败。请在原生 Codex 查看登录、连接和任务状态。';
}

async function checkCodexConnection(makeClient = localClient) {
  let client;
  try {
    client = await makeClient({onEnd(){},onNotice(){},onQuestion(){}});
    await client.initialize();
  } catch (error) {
    client?.close();
    return {connected:false,canExecute:false,detail:error.message};
  }
  try {
    const windows = process.platform === 'win32';
    const probe = windows
      ? [path.join(process.env.SystemRoot || 'C:\\Windows','System32','cmd.exe'),'/d','/c','echo KANSHAN_OK']
      : ['/bin/echo','KANSHAN_OK'];
    const result = await client.request('command/exec',{command:probe,cwd:os.tmpdir(),
      sandboxPolicy:{type:'readOnly',networkAccess:false},timeoutMs:8000});
    if (result?.exitCode === 0 && String(result.stdout).trim() === 'KANSHAN_OK')
      return {connected:true,canExecute:true,detail:'已连接本机 Codex，只读命令执行成功。'};
    throw new Error('只读命令没有成功执行。');
  } catch (error) {
    const readiness = process.platform === 'win32' ? await client.request('windowsSandbox/readiness',{}).catch(()=>null) : null;
    const reason = readiness?.status==='updateRequired' ? 'Codex 报告 Windows 沙箱需要更新。请在原生 Codex 完成运行环境设置，然后再检查。' : error.message;
    return {connected:true,canExecute:false,detail:'Codex 已连接。项目命令检查失败。'+reason};
  } finally {client.close();}
}

async function localClient(callbacks) {
  let executable;
  try { executable = findCodex(); }
  catch (originalError) {
    if (process.platform !== 'win32') throw originalError;
    // Explorer-launched apps may have an older PATH, and WindowsApps often
    // permits launching a package binary while denying directory enumeration.
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    try {
      const script = "Get-AppxPackage -Name OpenAI.Codex | Where-Object PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' | Select-Object -First 1 -ExpandProperty InstallLocation";
      const {stdout} = await promisify(execFile)(powershell,['-NoProfile','-NonInteractive','-Command',script],{
        windowsHide:true,timeout:6000,maxBuffer:8192,encoding:'utf8',
      });
      const folder = stdout.trim();
      if (!path.isAbsolute(folder) || !/^OpenAI\.Codex_[\d.]+_(?:x64|arm64)__2p2nqsd0c76g0$/i.test(path.basename(folder))) throw originalError;
      executable = path.join(folder,'app','resources','codex.exe');
      if (!fs.statSync(executable).isFile()) throw originalError;
    } catch { throw originalError; }
  }
  return new CodexClient({...callbacks,executable:() => executable});
}

class CodexClient {
  constructor({onNotice, onEnd, onQuestion, executable = findCodex, spawnProcess = spawn}) {
    this.pending = new Map();
    this.nextId = 0;
    this.open = true;
    this.child = spawnProcess(executable(), ['app-server', '--listen', 'stdio://'], {
      windowsHide:true, shell:false, stdio:['pipe','pipe','pipe'], cwd:os.homedir(),
    });
    this.child.stderr.resume(); // May contain configuration details. Never forward into the user's journal.
    this.reader = readline.createInterface({input:this.child.stdout, crlfDelay:Infinity});
    this.reader.on('line', line => {
      if (!this.open) return;
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event && Object.hasOwn(event, 'id') && event.method) {
        const deny = {
          'item/commandExecution/requestApproval':{decision:'cancel'},
          'item/fileChange/requestApproval':{decision:'cancel'},
          'item/permissions/requestApproval':{permissions:{},scope:'turn'},
        }[event.method];
        let answered=false;
        const reply = result => {
          if (answered || !this.open) throw new Error('Codex 的请求已结束。');
          const value=result ?? deny;
          this.send(value ? {id:event.id,result:value} :
            {id:event.id,error:{code:-32601,message:'Interactive request unavailable.'}});
          answered=true;
        };
        try {
          const retained=onQuestion(event.method,event.params||{},reply,event.id);
          if(retained!==true && !answered)reply();
        } catch {if(!answered && this.open){try{reply();}catch{}}}
      } else if (event && Object.hasOwn(event, 'id')) {
        const entry = this.pending.get(event.id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(event.id);
        if (event.error) entry.reject(new Error(rpcProblem(String(event.error.message))));
        else entry.resolve(event.result);
      } else if (event?.method) onNotice(event.method, event.params || {});
    });
    const ended = () => {
      if (!this.open) return;
      this.close();
      onEnd();
    };
    this.child.once('error', ended);
    this.child.once('close', ended);
    this.child.stdin.on('error', ended);
    this.reader.on('error', ended);
    this.child.stdout.on('error', ended);
    this.child.stderr.on('error', ended);
    this.child.stdout.once('end', ended);
    this.child.stdout.once('close', ended);
  }
  send(message) {
    if (!this.open || !this.child.stdin.writable) throw new Error('Codex 连接已关闭。');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  request(method, params) {
    const id = ++this.nextId;
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Codex 未在约定时间内响应。可在原生 Codex 查看状态后重试。'));
      }, 30000);
      timer.unref?.();
      this.pending.set(id,{resolve,reject,timer});
      try { this.send({id,method,params}); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  async initialize() {
    await this.request('initialize',{clientInfo:{name:'kanshan_desk',title:'刘看山桌宠',version:require('../package.json').version}});
    this.send({method:'initialized'});
    const auth = await this.request('account/read',{refreshToken:false});
    if (!auth || (auth.requiresOpenaiAuth && !auth.account)) throw new Error('Codex 尚未登录。请在原生 Codex 登录后重新派发。');
  }
  close() {
    if (!this.open) return;
    this.open = false;
    for (const {reject,timer} of this.pending.values()) {
      clearTimeout(timer); reject(new Error('Codex 连接已关闭。'));
    }
    this.pending.clear();
    this.reader.close();
    this.child.stdin.end();
    // EOF lets app-server dispose turn resources. Bound shutdown if the native host hangs.
    const child = this.child;
    const timer = setTimeout(() => { if (child.exitCode == null && !child.signalCode) child.kill(); }, 1800);
    timer.unref?.();
    child.once('close', () => clearTimeout(timer));
  }
}

module.exports = { CodexClient, findCodex, localClient, rpcProblem, checkCodexConnection };
