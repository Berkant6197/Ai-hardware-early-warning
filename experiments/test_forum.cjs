const assert=require('node:assert/strict');
const {RagService}=require('../backend/dist/ai-assistant/rag.service');
const {forumScores}=require('../backend/dist/ai-assistant/forum-model');
const {forumWeights}=require('../backend/dist/ai-assistant/forum-weights');
const rag=new RagService();
const rows=require('./forum_split.json').filter(x=>x.scores).map(({text,label,scores,url})=>{
 const {rule,learned,cases}=rag.matchCases(text);
 const ts=forumScores(text);
 assert.ok(ts.every((x,i)=>Math.abs(x-scores[i])<1e-5));
 const map=t=>({sata:'disk',memory:'memtest'}[t]||t||'other');
 return {label,url,old:map(rule),raw:forumWeights.labels[ts.indexOf(Math.max(...ts))],combined:map(cases[0]?.topic)};
});
for(const k of ['old','raw','combined']){
 const n=rows.filter(r=>r.label!=='other');
 const ok=n.filter(r=>r[k]===r.label).length, wrong=n.filter(r=>r[k]!=='other'&&r[k]!==r.label).length;
 console.log(k,{ok,wrong,miss:n.length-ok-wrong,falseMatches:rows.filter(r=>r.label==='other'&&r[k]!=='other').length});
}
for(const l of forumWeights.labels){
 const group=rows.filter(r=>r.label===l);
 console.log(l,group.length,...['old','raw','combined'].map(k=>group.filter(r=>r[k]===l).length));
}
require('fs').writeFileSync(__dirname+'/forum_predictions.json',JSON.stringify(rows,null,2));
