// Per-view badge visibility: which fields render on nodes/cards/rows/bars
// (BADGE_FIELDS_BY_VIEW), the current on/off state (badgesOn), and its
// persistence (badgeOn/loadBadgesOn/saveBadgesOn). Shared across ALL views
// (graph, board, tree, timeline) and the badge popover, so these stay BARE
// globals — like the loading indicator — rather than a namespace: the already-
// extracted timeline module and the board/tree sections call badgeOn() bare.
// Relocated from app.js (REFACTORING_PLAN.md). Reads bare `App.state.mode` at call time.
// Loads after app/state-globals.js, before app.js.
window.App = window.App || {};

// label = English fallback; labelKey is what the popover shows.
const BADGE_FIELDS_BY_VIEW={
  graph:[
    {key:'childCount',labelKey:'badgePanel.field.childCount',label:'Child count'},
    {key:'priority',labelKey:'badgePanel.field.priority',label:'Priority'},
    {key:'assigned',labelKey:'badgePanel.field.assignee',label:'Assignee'},
    {key:'state',labelKey:'badgePanel.field.state',label:'State'},
    {key:'est',labelKey:'badgePanel.field.estimate',label:'Estimate (h)'},
    {key:'tags',labelKey:'badgePanel.field.tags',label:'Tags'},
    {key:'iteration',labelKey:'badgePanel.field.sprint',label:'Sprint'},
  ],
  board:[
    {key:'assigned',labelKey:'badgePanel.field.assignee',label:'Assignee'},
    {key:'type',labelKey:'badgePanel.field.type',label:'Type'},
    {key:'priority',labelKey:'badgePanel.field.priority',label:'Priority'},
    {key:'state',labelKey:'badgePanel.field.state',label:'State'},
    {key:'est',labelKey:'badgePanel.field.estimateBar',label:'Estimate / time bar'},
    {key:'tags',labelKey:'badgePanel.field.tags',label:'Tags'},
  ],
  tree:[
    {key:'priority',labelKey:'badgePanel.field.priority',label:'Priority'},
    {key:'state',labelKey:'badgePanel.field.state',label:'State'},
    {key:'tags',labelKey:'badgePanel.field.tags',label:'Tags'},
  ],
  timeline:[
    {key:'priority',labelKey:'badgePanel.field.priorityPrefix',label:'Priority (bar prefix)'},
    {key:'state',labelKey:'badgePanel.field.statePill',label:'State pill on label'},
    {key:'assigned',labelKey:'badgePanel.field.assigneeChip',label:'Assignee chip'},
  ],
};
const badgesOn={
  graph:{childCount:true,priority:true,assigned:true,state:true,est:true,tags:true,iteration:true},
  board:{assigned:true,type:true,priority:true,state:true,est:true,tags:true},
  tree:{priority:true,state:true,tags:true},
  timeline:{priority:true,state:false,assigned:false},
};
// True iff the (view, key) toggle is on. View defaults to the current App.state.mode
// — pass an explicit view when the call site renders for a specific view
// regardless of what's focused (e.g., gstyle is always 'graph').
function badgeOn(k,view){view=view||App.state.mode;const m=badgesOn[view];return !m||m[k]!==false;}
function loadBadgesOn(){
  try{
    const s=App.prefs.get('badges');
    if(s){const p=JSON.parse(s);Object.keys(badgesOn).forEach(v=>{
      if(p[v]&&typeof p[v]==='object')Object.keys(badgesOn[v]).forEach(k=>{if(typeof p[v][k]==='boolean')badgesOn[v][k]=p[v][k];});
    });}
    const legacy=App.prefs.get('graphBadges');   // migrate v1 single-view format
    if(legacy){const op=JSON.parse(legacy);Object.keys(badgesOn.graph).forEach(k=>{if(typeof op[k]==='boolean')badgesOn.graph[k]=op[k];});}
  }catch(e){}
}
function saveBadgesOn(){App.prefs.set('badges',JSON.stringify(badgesOn));}
