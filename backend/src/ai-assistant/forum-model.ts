import { forumWeights as model } from './forum-weights';

export function forumScores(input: string) {
  const q=input.toLocaleLowerCase('tr-TR').normalize('NFD').replace(/ı/g,'i')
    .replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim();
  const counts=new Map<string,number>();
  for(const n of [3,4]) for(let i=0;i+n<=q.length;i++) {
    const gram=q.slice(i,i+n);
    if(model.features[gram]) counts.set(gram,(counts.get(gram)??0)+1);
  }
  const sums=model.labels.map(()=>0);
  let norm=0;
  for(const [gram,count] of counts){
    const [idf,...weights]=model.features[gram];
    const v=idf*count;
    norm+=v*v;
    weights.forEach((w,i)=>sums[i]+=v*w);
  }
  return sums.map(s=>s/Math.sqrt(norm||1));
}

// Only support retrieval. A cosine similarity is not a failure probability.
export function forumTopic(q:string) {
  if (/oneri|program|gecmis|hafta|son ay|ozet|isinmiyor|sorun yok|kaybolmuyor|almiyorum|olmuyor|degil|normal calis/.test(q)) return;
  const ranked=forumScores(q).map((score,i)=>({topic:model.labels[i],score})).sort((a,b)=>b.score-a.score);
  const {topic,score}=ranked[0];
  if(score<0.22 || score-ranked[1].score<0.055) return;
  const thermal=/isin|[89]\d\s*(?:derece|c\b)|1\d\d\s*(?:derece|c\b)|asiri sicak|sicakli[k g].*(?:art|yuksek|cik)/;
  const cues: Record<string,boolean>={
    heat:/islemci|cpu|ryzen|\br[3579]\b|\bi[3579]\b/.test(q)&&thermal.test(q),
    gpu_heat:/ekran kart|gpu|hotspot|gtx|rtx|\brx\b/.test(q)&&thermal.test(q),
    black:/ekran|goruntu|monitor|sinyal/.test(q)&&/siyah|karar|gid|gitt|gitme|sinyal yok|no signal|kaybol/.test(q),
    disk:/disk|ssd|hdd/.test(q)&&/gormu|gormeme|gozukmu|gorunmu|kaybol|algilami/.test(q),
    memtest:/\bram|bellek|memtest|xmp/.test(q)&&/mavi ekran|hata|cokuyor|bsod/.test(q),
  };
  return cues[topic]?topic:undefined;
}
