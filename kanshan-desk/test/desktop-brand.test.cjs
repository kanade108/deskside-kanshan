const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {appId,registerStartMenu}=require('../src/desktop-brand.cjs');

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'kanshan-shortcuts-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const programs=path.join(root,'Programs');
  fs.mkdirSync(programs);
  const old=path.join(programs,'Electron.lnk'), shortcut=path.join(programs,'桌边有山.lnk');
  const oldTarget=path.join(root,'KanshanDesk','runtime','electron-45.5.0','electron.exe');
  const shell={
    readShortcutLink:file=>JSON.parse(fs.readFileSync(file,'utf8')),
    writeShortcutLink(file,_operation,data) {fs.writeFileSync(file,JSON.stringify(data));return true;},
  };
  const app={isPackaged:false,getAppPath:()=>path.join(root,'project with spaces'),
    toastActivatorCLSID:'{AE2074A1-A826-463E-9DFD-DA19D136AB81}',setToastActivatorCLSID(value){this.toastActivatorCLSID=value;}};
  return {old,shortcut,oldTarget,app,shell,register:()=>registerStartMenu(app,shell,programs,root)};
}

test('migrate the owned legacy shell registration, keeping notifications and a usable source shortcut',t=>{
  const {old,shortcut,oldTarget,app,shell,register}=fixture(t);
  const clsid='{D9F8E3F7-3ED3-4113-AA43-AEA7FBC82984}';
  shell.writeShortcutLink(old,'create',{appUserModelId:'cn.kanshan.desk',target:oldTarget,toastActivatorClsid:clsid});
  register();
  const current=shell.readShortcutLink(shortcut);
  assert.equal(fs.existsSync(old),false);
  assert.equal(app.toastActivatorCLSID,clsid);
  assert.equal(current.toastActivatorClsid,clsid);
  assert.equal(current.target,process.execPath);
  assert.equal(current.appUserModelId,appId);
  assert.equal(current.args,'"'+app.getAppPath()+'"');
  assert.equal(current.icon,current.target);
  assert.equal(current.description,'桌边有山');
  shell.writeShortcutLink=()=>assert.fail('Registration should be stable across restarts');
  register();
});

test('an unrelated Electron shortcut survives, and a failed write preserves the old owned entry',t=>{
  const {old,shortcut,oldTarget,shell,register}=fixture(t);
  const unrelated={appUserModelId:'another.application',target:oldTarget};
  shell.writeShortcutLink(old,'create',unrelated);
  register();
  assert.deepEqual(shell.readShortcutLink(old),unrelated);
  fs.unlinkSync(shortcut);
  shell.writeShortcutLink(old,'create',{appUserModelId:appId,target:oldTarget});
  shell.writeShortcutLink=()=>false;
  assert.throws(register,/开始菜单/);
  assert.ok(fs.existsSync(old));
});

test('an existing named shortcut moves out of the old Electron taskbar group',t=>{
  const {shortcut,oldTarget,shell,register}=fixture(t);
  shell.writeShortcutLink(shortcut,'create',{appUserModelId:'cn.kanshan.desk',target:oldTarget});
  register();
  const updated=shell.readShortcutLink(shortcut);
  assert.notEqual(updated.appUserModelId,'cn.kanshan.desk');
  assert.equal(updated.appUserModelId,appId);
  assert.equal(updated.icon,updated.target);
});
