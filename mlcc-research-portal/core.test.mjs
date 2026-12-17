import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {newDraft,errorsForStep,allErrors,checkFile,escapeHTML,CONSULTANTS,DOCUMENTS} from './core.mjs';
function complete(){const d=newDraft();d.fields={...d.fields,name:'Sample Person',email:'sample@example.org',phone:'+234000000000',qualifications:'Sample MPH',designation:'Researcher',institution:'Example University',title:'Sample study',purpose:'Funded research',summary:'A sample study overview',objectives:'Describe sample outcomes',design:'Retrospective cohort',area:'Breast cancer',resources:'Data access',startDate:'2027-03-01',endDate:'2027-09-01',funding:'Self-funded / unfunded',conflicts:'None',ethicsBody:'LUTH HREC',ethicsRef:'SAMPLE-001',ethicsDate:'2026-12-01'};d.suggest=true;for(const doc of DOCUMENTS.filter(x=>x.required))d.documents[doc.id]={name:doc.id+'.pdf',size:100,key:doc.id};return d;}
test('directory contains ten unique oncologists',()=>{assert.equal(CONSULTANTS.length,10);assert.equal(new Set(CONSULTANTS.map(c=>c.id)).size,10);});
test('all profile photographs and the official logo are valid local image files',()=>{for(const photo of [...CONSULTANTS.map(c=>c.photo),'assets/medserve-logo.png']){const bytes=readFileSync(new URL(photo,import.meta.url));assert.ok(bytes.length>1000,photo);assert.ok(bytes.subarray(0,3).equals(Buffer.from([255,216,255]))||bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),photo);}});
test('consultant directory opens with Sowunmi, Joseph and Alabi, with source links kept outside the public records', () => {
  assert.deepEqual(CONSULTANTS.slice(0, 3).map(consultant => consultant.id), ['sowunmi', 'joseph', 'alabi']);
  for (const consultant of CONSULTANTS) {
    assert.ok(!('source' in consultant || 'credentialsSource' in consultant || 'portfolioSource' in consultant));
  }
});
test('empty applicant cannot progress',()=>assert.ok(errorsForStep(newDraft(),0).length>=6));
test('complete sample application passes all requirements',()=>assert.deepEqual(allErrors(complete()),[]));
test('invalid email fails',()=>{const d=complete();d.fields.email='wrong';assert.ok(errorsForStep(d,0).some(x=>x.includes('valid email')));});
test('separate PI details required when applicant is not PI',()=>{const d=complete();d.fields.applicantIsPI='No';assert.equal(errorsForStep(d,0).length,2);});
test('separate PI email validated',()=>{const d=complete();d.fields.applicantIsPI='No';d.fields.piName='PI Sample';d.fields.piEmail='wrong';assert.ok(errorsForStep(d,0).some(x=>x.includes('valid principal')));});
test('end date before start date fails',()=>{const d=complete();d.fields.endDate='2027-01-01';assert.ok(errorsForStep(d,1).some(x=>x.includes('end date')));});
test('incomplete co-investigator fails',()=>{const d=complete();d.team=[{name:'Example'}];assert.ok(errorsForStep(d,1).some(x=>x.includes('team member')));});
test('additional staff cannot replace oncologist or recommendation',()=>{const d=complete();d.suggest=false;d.staff=[{name:'Sample Staff',email:'staff@example.org',role:'Research',contribution:'Analysis',contacted:'No'}];assert.ok(errorsForStep(d,2).some(x=>x.includes('Select an oncologist')));});
test('selected collaborator requires contact status',()=>{const d=complete();d.suggest=false;d.collaborators=['alabi'];assert.ok(errorsForStep(d,2).some(x=>x.includes('contacted')));d.fields.contacted.alabi='No';assert.deepEqual(errorsForStep(d,2),[]);});
test('additional staff email must be valid',()=>{const d=complete();d.staff=[{name:'Example',email:'wrong',role:'Research',contribution:'Analysis',contacted:'No'}];assert.ok(errorsForStep(d,2).some(x=>x.includes('valid email')));});
test('funded studies require funder disclosures',()=>{const d=complete();d.fields.funding='Funded';assert.ok(errorsForStep(d,3).some(x=>x.includes('Sponsor')));});
test('consent is conditionally required',()=>{const d=complete();d.fields.consentApplicable='Yes';assert.ok(errorsForStep(d,4).some(x=>x.includes('consent')));d.documents.consent={name:'consent.pdf'};assert.deepEqual(errorsForStep(d,4),[]);});
test('all four mandatory supporting documents enforced',()=>{const d=complete();d.documents={};assert.equal(errorsForStep(d,4).length,4);});
test('expired approval is flagged',()=>{const d=complete();d.fields.ethicsExpiry='2020-01-01';assert.ok(errorsForStep(d,4).some(x=>x.includes('expired')));});
test('file checks reject executables, empty and oversized files',()=>{assert.ok(checkFile({name:'bad.exe',size:20}));assert.ok(checkFile({name:'file.pdf',size:0}));assert.ok(checkFile({name:'file.pdf',size:10*1024*1024+1}));assert.equal(checkFile({name:'file.PDF',size:10*1024*1024}),null);});
test('user-provided text is HTML escaped',()=>{assert.equal(escapeHTML('<script>"&\'</script>'),'&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;');});
test('drafts have unique ids and no automatic collaborator agreement',()=>{const a=newDraft(),b=newDraft();assert.notEqual(a.id,b.id);assert.deepEqual(a.collaborators,[]);assert.equal(a.suggest,false);});
