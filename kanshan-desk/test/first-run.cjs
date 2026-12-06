// Start the production entry without --smoke, in a fresh profile. This process
// owns all the windows it inspects and asks Electron to quit when done.
const fs = require('node:fs');
const path = require('node:path');
const {app,BrowserWindow} = require('electron');
require('./electron-isolation.cjs').isolateElectron(require('electron'));
const assert = require('node:assert/strict');
const profile = fs.mkdtempSync(path.join(app.getPath('temp'),'kanshan-first-run-'));
app.setPath('userData',profile);
const failures = [];
app.on('web-contents-created',(_event,contents)=>{
  contents.on('console-message',event=>{if (event.level==='error') failures.push(event.message);});
  contents.on('did-fail-load',(_e,_code,reason)=>failures.push(reason));
  contents.on('render-process-gone',(_e,details)=>failures.push(details.reason));
});
require('../src/main.cjs');
app.whenReady().then(async()=>{
  try {
    for (let i=0;i<80;i++) {
      const views=BrowserWindow.getAllWindows();
      const dashboard=views.find(win=>win.webContents.getURL().endsWith('/index.html'));
      if (dashboard?.isVisible() && !dashboard.webContents.isLoading()) {
        const ready=await dashboard.webContents.executeJavaScript(
          "document.title==='看山手帐' && typeof window.kanshan?.action==='function' && Boolean(document.querySelector('[data-route=today]')) && typeof state!=='undefined' && Boolean(state?.settings)");
        if (ready) {
          assert.equal(views.length,3);
          assert.ok(fs.existsSync(path.join(profile,'timebook.sqlite')));
          assert.deepEqual(failures,[]);
          console.log('PASS: first run opened the dashboard with renderer, preload, local state and all 3 windows.');
          return;
        }
      }
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw new Error('First run did not open the dashboard. '+failures.join(' / '));
  } catch(error) {console.error(error);process.exitCode=1;}
  finally {app.quit();}
});
