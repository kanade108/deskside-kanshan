// Interactive Windows regression. Only invoked in a disposable smoke profile.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtempSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { nativeImage, screen } = require('electron');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = async function verifyDisplay({ mainWindow, action, timeline }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kanshan-edge-test-'));
  const page = path.join(dir, 'sample.html');
  writeFileSync(page, '<title>Kanshan capture fixture</title><body style="background:#fa18ca">Edge capture test</body>');
  const edge = path.join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe');
  const originalFetch = global.fetch;
  let pinkFrames = 0, cyanFrames = 0;
  global.fetch = async (url, options) => {
    assert.equal(new URL(url).hostname, 'example.invalid');
    const last = JSON.parse(options.body).messages.at(-1).content.at(-1);
    const pixels = nativeImage.createFromDataURL(last.image_url.url).resize({ width: 120 }).toBitmap();
    let pink = 0, cyan = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] > 150 && pixels[i+1] < 60 && pixels[i+2] > 210) pink++;
      if (pixels[i] > 195 && pixels[i+1] > 200 && pixels[i+2] < 45) cyan++;
    }
    if (pink > pixels.length / 80) pinkFrames++;
    if (cyan > pixels.length / 140) cyanFrames++;
    const activity = cyan > pixels.length / 140 && pink > pixels.length / 80 ? '双窗口' :
      pink > pixels.length / 80 ? '粉色测试页' : '其他画面';
    const content = JSON.stringify({category:'unknown', activity, summary:'测试画面'});
    return { ok: true, json: async () => ({ choices: [{message: {content}}] }) };
  };
  let child;
  const count = (app) => timeline.db.prepare(
    'SELECT coalesce(sum(f.recognized),0) n FROM frame_counts f JOIN activity a ON a.id=f.activity_id WHERE a.app=?'
  ).get(app).n;
  async function expectFrames(app) {
    const initial = count(app);
    for (let i=0; i<45 && count(app)-initial < 3; i++) await wait(1000);
    const total = count(app)-initial;
    assert.ok(total >= 3, app + ' captured ' + total + ' (pink=' + pinkFrames + ', cyan=' + cyanFrames + ')');
    console.log(app + ': ' + total + ' recognized desktop frames');
  }
  try {
    await action(mainWindow, 'settings', { endpoint:'https://example.invalid/v1', model:'fixture', visionEnabled:true, scope:'display', seconds:6, watchIdle:true });
    await action(mainWindow, 'observe', { enabled:true, consent:true });
    mainWindow.setPosition(80,80);
    mainWindow.show();
    mainWindow.focus();
    child = spawn(edge, ['--user-data-dir='+dir, '--no-first-run', '--disable-background-mode', '--disable-sync', '--disable-features=msEdgeFirstRunExperience', '--start-maximized', pathToFileURL(page).href], {stdio:'ignore'});
    // Windows may keep the calling terminal in the foreground on launch.
    const area = screen.getPrimaryDisplay().workArea;
    const activation = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-Command',
      `Add-Type -Namespace Fixture -Name Window -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h,int n); [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr h,System.IntPtr order,int x,int y,int w,int hgt,uint flags);';
      for($i=0;$i -lt 30;$i++){
        $fixture=Get-Process msedge -ErrorAction SilentlyContinue | Where-Object {$_.MainWindowTitle -like 'Kanshan capture fixture*'} | Select-Object -First 1;
        if($fixture){[void][Fixture.Window]::ShowWindow($fixture.MainWindowHandle,9);
          if([Fixture.Window]::SetWindowPos($fixture.MainWindowHandle,[IntPtr](-1),0,0,${Math.round(area.width/2)},${Math.round(area.height*0.8)},64)){exit 0}};
        Start-Sleep -Milliseconds 500
      };exit 1`
    ], {windowsHide:true, stdio:'ignore'});
    const activated = await new Promise(resolve => activation.once('exit',resolve));
    console.log('Edge fixture activation:', activated);
    await expectFrames('粉色测试页');
    assert.ok(pinkFrames >= 2, 'Expected visible pink Edge pixels');
    mainWindow.setBounds({x:area.x+Math.round(area.width/2),y:area.y,width:Math.round(area.width/2),height:area.height});
    await mainWindow.webContents.executeJavaScript(`(() => {
      const dialog = document.createElement('dialog');
      const marker = document.createElement('canvas');
      marker.width = 360;
      marker.height = 330;
      const context = marker.getContext('2d');
      context.fillStyle = '#00ffff';
      context.fillRect(0, 0, marker.width, marker.height);
      dialog.append(marker);
      document.body.append(dialog);
      dialog.showModal();
    })()`);
    mainWindow.setAlwaysOnTop(true, 'screen-saver');
    mainWindow.show();
    mainWindow.focus();
    await expectFrames('双窗口');
  } finally {
    await action(mainWindow, 'observe', { enabled:false });
    global.fetch = originalFetch;
    if (child && child.exitCode === null) child.kill();
  }
};
