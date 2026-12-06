const {monthlyWeekday}=require('./calendar.cjs');

const digits='零一二三四五六七八九';
const cn='[零〇一二两三四五六七八九十\\d]{1,3}';
const clockPattern=new RegExp('(凌晨|清晨|早上|上午|中午|下午|傍晚|晚上)?\\s*('+cn+')(?:\\s*:\\s*(\\d{1,3})(?!\\d)|[点时](半|一刻|三刻|'+cn+'分?)?(?:整|钟)?)(?!\\d)','u');
const ordinalPattern=/((?:本|这|下下|下)(?:个)?月)(?:的)?第([一二三四五1-5])个?(?:星期|礼拜|周)([一二三四五六日天])(?:的)?/u;
const datePattern=new RegExp('(?:(\\d{4}|[零〇一二三四五六七八九]{4})年\\s*|(今年|明年|后年)\\s*)?('+cn+')月\\s*('+cn+')(?:日|号)','u');
const numericDate=/(?<![\d/-])(?:(\d{4})([-/]))?(\d{1,2})([-/])(\d{1,2})(?![\d/-])/u;
const relativeDay=/大后天|后天|明天|明晚|明早|今天|今晚|今早/u;
const duration=/(?<![\d零〇一二两三四五六七八九十])(\d+|[零〇一二两三四五六七八九十]+)\s*(分钟|(?:个)?小时)后/u;
const broadPeriod=/凌晨|清晨|早上|上午|中午|下午|傍晚|晚上/u;
const unsupported=/星期|礼拜|周[一二三四五六日末天]|(?:[上下本这]个?|每)月|每天|每周|工作日|月底|月初|月末|昨[天晚早]|前天|[上下]午|[早晚]上|凌晨|(?:\d|[一二三四五六七八九十])(?:月|[号日]|[点时]|:)|分钟后|小时后|之后再|(?:一|两|三)天后/u;

function number(s) {
  if (/^\d+$/u.test(s)) return Number(s);
  s=s.replaceAll('两','二').replaceAll('〇','零');
  if (/^[零一二三四五六七八九]+$/u.test(s)) return Number([...s].map(c=>digits.indexOf(c)).join(''));
  const tens=/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/u.exec(s);
  return tens?(tens[1]?digits.indexOf(tens[1]):1)*10+(tens[2]?digits.indexOf(tens[2]):0):NaN;
}
function localDate(year,month,day) {
  const d=new Date(year,month-1,day);
  return year>=1000 && d.getFullYear()===year && d.getMonth()===month-1 && d.getDate()===day ? +d:null;
}
function clockOn(day,clock) {
  const d=new Date(day), h=Math.floor(clock/60), m=clock%60;
  d.setHours(h,m,0,0);
  return d.getHours()===h && d.getMinutes()===m?+d:null;
}
function readCalendar(text,now) {
  const today=new Date(now);
  today.setHours(0,0,0,0);
  const ordinal=ordinalPattern.exec(text);
  if (ordinal) {
    const weekday='一二三四五六'.indexOf(ordinal[3])+1 || 7;
    try {
      return {match:ordinal[0],day:monthlyWeekday(now,{monthOffset:ordinal[1].startsWith('下下')?2:Number(ordinal[1].startsWith('下')),
        ordinal:number(ordinal[2]),weekday,time:'00:00'})};
    } catch {return {match:ordinal[0],invalid:true};}
  }
  const named=datePattern.exec(text), iso=named?null:numericDate.exec(text);
  if (named || iso) {
    let year=today.getFullYear(),month,day,explicit;
    if (named) {
      if (named[1]) year=number(named[1]);
      if (named[2]) year+=['今年','明年','后年'].indexOf(named[2]);
      month=number(named[3]); day=number(named[4]); explicit=Boolean(named[1] || named[2]);
    } else {
      if (iso[1]) year=Number(iso[1]);
      if (iso[1] && iso[2]!==iso[4]) return {match:iso[0],invalid:true};
      month=Number(iso[3]);day=Number(iso[5]);explicit=Boolean(iso[1]);
    }
    if (!explicit && (month<today.getMonth()+1 || month===today.getMonth()+1 && day<today.getDate())) year++;
    const date=localDate(year,month,day);
    return {match:(named || iso)[0],day:date,invalid:date==null};
  }
  const relative=relativeDay.exec(text);
  if (!relative) return null;
  const value=relative[0];
  today.setDate(today.getDate()+(value.startsWith('明')?1:value==='后天'?2:value==='大后天'?3:0));
  return {match:value,day:+today,period:value};
}
function readClock(text,period='') {
  const m=clockPattern.exec(text);
  if (!m) return null;
  let hour=number(m[2]),minute=0;
  const hint=m[1] || period;
  if (m[3]!=null) minute=Number(m[3]);
  else if (m[4]) minute=({半:30,一刻:15,三刻:45})[m[4]] ?? number(m[4].replace(/分$/u,''));
  if (hour<12 && (/下午|晚|傍晚/u.test(hint) || hint==='中午' && hour>=1 && hour<=3)) hour+=12;
  if (hour===12 && /凌晨/u.test(hint)) hour=0;
  const invalid=!Number.isInteger(hour) || hour<0 || hour>23 || !Number.isInteger(minute) || minute<0 || minute>59 ||
    hint==='中午' && (hour<10 || hour>15);
  return {match:m[0],clock:invalid?null:60*hour+minute,invalid};
}
function removeAt(text,match) {
  const i=text.indexOf(match);
  return text.slice(0,i).replace(/(?:安排在|定在|在|于)$/u,'')+text.slice(i+match.length);
}

// Keep the day and clock separately so a clarification can fill only the missing part.
function scheduleTime(text,now) {
  const d=duration.exec(text);
  if (d) {
    const n=number(d[1]);
    const valid=Number.isInteger(n) && n>0 && n<=10000;
    return {rest:text.replace(d[0],''),match:d[0],due:valid?now+n*(d[2]==='分钟'?60000:3600000):null,invalid:!valid};
  }
  const date=readCalendar(text,now);
  const withoutDay=date?removeAt(text,date.match):text;
  const time=readClock(withoutDay,date?.period);
  const period=!time && broadPeriod.exec(withoutDay);
  if (!date && !time && !period) return {rest:text};
  let rest=time?removeAt(withoutDay,time.match):period?removeAt(withoutDay,period[0]):withoutDay;
  if (date && time && withoutDay.trimStart().startsWith('T'+time.match)) rest=rest.replace('T','');
  const match=[date?.match,time?.match || period?.[0]].filter(Boolean).join('');
  const due=time?.clock!=null?clockOn(date?.day??now,time.clock):null;
  return {rest,match,day:date?.day,clock:time?.clock,due,needsClock:Boolean(period),invalid:Boolean(date?.invalid || time?.invalid || time && due==null)};
}
function readTime(raw,now) {
  const value=scheduleTime(raw.normalize('NFKC'),now);
  return !value.invalid && value.due!=null?{due:value.due,match:value.match}:null;
}
module.exports={readTime,scheduleTime,clockOn,unsupported};
