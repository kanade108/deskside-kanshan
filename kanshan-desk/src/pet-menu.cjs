// Keep native menu order and preference labels together. An omitted preference
// means visible, so an upgrade retains new and existing shortcuts by default.
const groups = [
  [
    {id:'chat', label:'和看山聊聊'},
    {id:'screen', label:'看一眼当前画面'},
  ],
  [
    {id:'book', label:'打开手帐', fixed:true},
    {id:'goals', label:'目标与打卡'},
    {id:'watch', label:'盯一个变化…'},
    {id:'codex', label:'Codex 工作台…'},
    {id:'new-task', label:'记一件待办'},
    {id:'today-activity', label:'今天的时间足迹'},
    {id:'persona', label:'陪伴方式'},
    {id:'observe', label:'开始／暂停观察'},
  ],
  [
    {id:'feed', label:'喂小鱼干'},
    {id:'sleep', label:'让刘看山睡会儿'},
  ],
  [
    {id:'settings', label:'偏好设置', fixed:true},
    {id:'toggle-pet', label:'显示／隐藏桌宠', fixed:true},
    {id:'quit', label:'退出刘看山', fixed:true},
  ],
];

const menuChoices = groups.flat().filter(item => !item.fixed);

function normalizeHiddenMenuItems(value) {
  return menuChoices.filter(item => Array.isArray(value) && value.includes(item.id)).map(item => item.id);
}

function petMenuTemplate(handlers, hidden) {
  const skipped = new Set(normalizeHiddenMenuItems(hidden));
  const result = [];
  for (const group of groups) {
    const items = group.filter(item => !skipped.has(item.id));
    if (!items.length) continue;
    if (result.length) result.push({type:'separator'});
    for (const {id,label} of items) {
      const handler = handlers[id];
      result.push(typeof handler === 'function' ? {id,label,click:handler} : {id,label,...handler});
    }
  }
  return result;
}

module.exports = {menuChoices, normalizeHiddenMenuItems, petMenuTemplate};
