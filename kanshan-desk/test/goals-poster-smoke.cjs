// Run with Electron. Everything, including Chromium's profile, uses the temporary directory.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {app,BrowserWindow,nativeImage} = require('electron');
require('./electron-isolation.cjs').isolateElectron(require('electron'));
const {Timeline} = require('../src/timeline.cjs');
const {Goals,exportGoalPoster} = require('../src/goals.cjs');
const folder = fs.mkdtempSync(path.join(os.tmpdir(),'kanshan-goal-render-'));
app.setPath('userData',path.join(folder,'profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed',()=>{});
let code=0;
app.whenReady().then(async()=>{
  const timeline=new Timeline(':memory:'), goals=new Goals(timeline);
  try {
    const day='2026-12-05', at=new Date(day+'T18:00').getTime();
    const segments=[
      ['09:15',48,'study_math','复习条件概率与独立事件'],
      ['11:10',68,'work_code','调试桌宠的提醒逻辑'],
      ['13:30',33,'work_write','整理项目演示提纲'],
      ['15:40',22,'leisure_video','观看旅行纪录片'],
      ['17:20',5,'unknown',''],
    ];
    for(const [start,minutes,code,activity] of segments) {
      const when=new Date(day+'T'+start).getTime();
      const id=timeline.start({now:when,app:'桌面画面',title:'',category:'unknown',planId:null});
      timeline.extend(id,when+minutes*60000);
      timeline.saveAnalysis(id,{category:'unknown',summary:'合成测试记录',activityCode:code,activity});
    }
    await goals.chat({action:'goal_start',title:'条件概率',deadline:day,availability:'18点',minutes:30,
      steps:[{title:'整理条件概率例题',due:at,minutes:20}]},{},at-60000);
    const [g]=goals.list(at-60000);
    await goals.chat({action:'goal_confirm',id:g.id,token:g.draft.token},{},at-60000);
    timeline.completeTask(goals.list(at)[0].nextStep.id,true,at);
    const early=timeline.addTask('提前校阅实验报告',at+3*86400000,at-1000);
    timeline.completeTask(early,true,at);
    const base={title:'周六的桌边手记',theme:'ink',showSteps:true};
    const daily={...base,kind:'day',day,showTasks:true};
    const cards=[{...base,id:g.id},{...base,id:g.id,showSteps:false},daily,
      {...daily,day:'2026-12-06',theme:'lake'},
      {...daily,showSteps:false,showTasks:false},{...daily,theme:'lake',title:'十二月的课堂、项目和书桌旁的时光'.repeat(4).slice(0,65)},
      {...daily,theme:'dusk'}, {...daily,showTasks:false}, {...daily,showSteps:false}];
    const images=[];
    const preview=new BrowserWindow({show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});
    await preview.loadFile(path.join(__dirname,'../ui/goal-poster.html'));
    for(let i=0;i<cards.length;i++){
      const file=path.join(folder,i+'.png');
      const result=await exportGoalPoster({goals,data:cards[i],parent:undefined,
        dialog:{showSaveDialog:async()=>({filePath:file})}});
      assert.equal(result.saved,true);
      const raw=fs.readFileSync(file),image=nativeImage.createFromBuffer(raw);
      assert.equal(image.isEmpty(),false);
      assert.deepEqual(image.getSize(),{width:1080,height:1440});
      const pixels=image.resize({width:64,height:64}).toBitmap();
      assert.ok(new Set(pixels).size>60);
      const card=cards[i];
      if(card.kind==='day') {
        const data={card:goals.dayPoster(card.day,card.showSteps,card.showTasks),title:card.title,showSteps:card.showSteps,theme:card.theme};
        const result=await preview.webContents.executeJavaScript(`(data=>{
          const canvas=document.createElement('canvas'), ctx=canvas.getContext('2d'), values=[],clipped=[];
          const fill=ctx.fillText.bind(ctx);
          ctx.fillText=(value,x,y,...rest)=>{
            values.push(String(value));
            const width=ctx.measureText(value).width;
            const left=ctx.textAlign==='right'?x-width:x;
            if(left<0 || left+width>canvas.width+1 || y<0 || y>=canvas.height) clipped.push(value);
            fill(value,x,y,...rest);
          };
          drawGoalPoster(canvas,data.card,data.title,data.showSteps,Date.now(),data.theme);
          return {image:canvas.toDataURL('image/png'),values,clipped};
        })(${JSON.stringify(data)})`);
        assert.deepEqual(nativeImage.createFromDataURL(result.image).toBitmap(),image.toBitmap());
        const written=result.values.join('');
        assert.doesNotMatch(written,/%|占比/);
        assert.deepEqual(result.clipped,[]);
        if(data.card.recordedMs) assert.match(written,/2小时29分/);
        else assert.match(written,/没有留下活动记录/);
        if(!card.showSteps) assert.doesNotMatch(written,/复习条件概率与独立事件|调试桌宠/);
        if(card.showTasks && data.card.day===day) assert.match(written,/提前校阅实验报告/);
        else assert.doesNotMatch(written,/提前校阅实验报告|整理条件概率例题/);
      }
      images.push(raw);
    }
    preview.destroy();
    assert.notDeepEqual(images[0],images[1],'hidden task names must change the exported poster');
    assert.notDeepEqual(images[2],images[3],'different dates, data and themes must render independently');
    if(process.argv.includes('--sample')) fs.writeFileSync(path.join(__dirname,'../时间手记示例.png'),images[2]);
    console.log('Rendered nine local 1080x1440 PNGs. Seven daily previews matched their exports, including independent task and activity visibility.');
  } finally {timeline.close();}
}).catch(error=>{code=1;console.error(error);}).finally(()=>{
  // Chromium may briefly retain lock files until the application exits.
  app.exit(code);
});
process.on('exit',()=>{try{fs.rmSync(folder,{recursive:true,force:true});}catch{}});
