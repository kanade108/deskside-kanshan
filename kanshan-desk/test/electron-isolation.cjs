const fixtureEndpoint='https://example.invalid/v1/chat/completions';
const fixtureImageMessages={
  manual:'允许「聊天附图与读屏」向这个地址发送画面吗？',
  watch:'允许「窗口盯梢」向这个地址发送画面吗？',
};

// Install before loading any windows. Each test runs in a dedicated process;
// even a fixture's finally block restores only this offline fetch/dialog set.
function isolateElectron({app,dialog,session,shell},host=globalThis) {
  let nextImage;
  function respond(options) {
    const allowed=nextImage && options.title==='图片发送授权' &&
      options.message===fixtureImageMessages[nextImage] &&
      options.detail?.split('\n',1)[0]===fixtureEndpoint &&
      options.buttons?.[0]==='允许此用途' && options.cancelId===1;
    nextImage=null;
    if (allowed) return 0;
    if (Number.isInteger(options.cancelId) && options.cancelId>=0) return options.cancelId;
    throw new Error('验收未提供此系统对话框的取消操作。');
  }
  dialog.showMessageBox=async (...args)=>({response:respond(args.at(-1)),checkboxChecked:false});
  dialog.showMessageBoxSync=(...args)=>respond(args.at(-1));
  dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]});
  dialog.showOpenDialogSync=()=>undefined;
  dialog.showSaveDialog=async()=>({canceled:true,filePath:''});
  dialog.showSaveDialogSync=()=>undefined;
  dialog.showErrorBox=(title,message)=>console.error(title,message);
  host.fetch=async()=>{throw new Error('验收只接受模拟请求，未连接网络。');};
  shell.openExternal=async()=>{throw new Error('验收不能打开外部链接。');};
  app.whenReady().then(()=>{
    session.defaultSession.webRequest.onBeforeRequest(
      {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_details,done)=>done({cancel:true}));
  });
  return {allowNextImage(use) {
    if (!Object.hasOwn(fixtureImageMessages,use)) throw new Error('未知的测试图片用途。');
    nextImage=use;
  }};
}

module.exports={fixtureEndpoint,isolateElectron};
