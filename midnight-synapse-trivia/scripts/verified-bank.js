// Run locally after editing the bank. The verified referee uses its own private schema.
import {readFileSync,writeFileSync} from 'node:fs';
import {validateDatabase} from './seed_and_validate.js';
const db=JSON.parse(readFileSync(new URL('../data/questions_db.json',import.meta.url)));
const {valid,errors}=validateDatabase(db);
if(!valid)throw Error(errors.join('; '));
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
// 006 is the original bank; hard questions ship in 007_trivia_hard.sql.
const rows=db.questions.filter(q=>!q.id.includes('_hard_')).map(q=>{
  if(q.media_url&&!q.text_prompt)throw Error('Missing fallback '+q.id);
  const prompt={text:q.text_prompt||q.question_ar,options:q.options_ar,category:q.category_slug};
  if(q.spoken_text)Object.assign(prompt,{speech:q.spoken_text,lang:q.lang_code});
  return '('+[quote(q.id),quote(q.category_slug),quote(JSON.stringify(prompt)),q.correct_index,quote(q.explanation_ar)].join(',')+')';
});
writeFileSync(new URL('../../supabase/migrations/202701010006_trivia_bank.sql',import.meta.url),
  '-- Generated from questions_db.json by scripts/verified-bank.js\nbegin;\ninsert into gold.trivia_bank(id,category,prompt,correct,explanation) values\n'+rows.join(',\n')+';\ncommit;\n');
