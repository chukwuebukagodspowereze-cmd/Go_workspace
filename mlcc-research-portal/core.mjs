export const STEPS = ['Your details', 'The research', 'Your collaborators', 'Funding & disclosures', 'Documents & ethics', 'Review application'];
export const CONSULTANTS = [
  {id:'alabi',name:'Dr. Adewumi Alabi',initials:'AA',role:'Consultant Clinical and Radiation Oncologist'},
  {id:'sowunmi',name:'Prof. Anthonia Sowunmi',initials:'AS',role:'Consultant Oncologist'},
  {id:'adegboyega',name:'Dr. Bolanle Adegboyega',initials:'BA',role:'Consultant Oncologist'},
  {id:'agbak wuru'.replace(' ',''),name:'Dr. Chidi Agbakwuru',initials:'CA',role:'Consultant Oncologist'},
  {id:'aje',name:'Dr. Eben Aje',initials:'EA',role:'Consultant Oncologist'},
  {id:'andero',name:'Dr. Temitope Andero',initials:'TA',role:'Consultant Oncologist'},
  {id:'habeebu',name:'Dr. Muhammad Habeebu',initials:'MH',role:'Consultant Oncologist'},
  {id:'joseph',name:'Dr. Adedayo Joseph',initials:'AJ',role:'Consultant Oncologist'},
  {id:'oshikanlu',name:'Dr. Bukola Oshikanlu',initials:'BO',role:'Consultant Oncologist'},
  {id:'uwagba',name:'Dr. Godwin Uwagba',initials:'GU',role:'Consultant Oncologist'}
];
export const DOCUMENTS = [
  {id:'cv',name:'Principal investigator CV or biosketch',required:true,help:'A current CV or biosketch for the named principal investigator.'},
  {id:'training',name:'Research ethics training',required:true,help:'CITI completion evidence or an equivalent accepted by the department.'},
  {id:'proposal',name:'Study proposal',required:true,help:'Your protocol, including objectives, methods and the support requested from MLCC.'},
  {id:'tool',name:'Data collection or survey tool',required:false,help:'Upload where relevant to your proposed study.'},
  {id:'ethics',name:'Ethics approval letter',required:true,help:'Approval from LUTH HREC or Nigeria’s National Health Research Ethics Committee (NHREC).'},
  {id:'consent',name:'Informed consent form',required:false,help:'Required where the proposed study involves obtaining participant consent.'}
];
export function newDraft(){return {id:crypto.randomUUID(),step:0,fields:{applicantIsPI:'Yes',contacted:{},ethicsBody:'',consentApplicable:'No',funding:'',purpose:''},collaborators:[],suggest:false,staff:[],team:[],documents:{},updatedAt:null};}
export function escapeHTML(value=''){return String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
export function checkFile(file){
  const ext=file.name.split('.').pop().toLowerCase();
  if(!['pdf','docx','png','jpg','jpeg'].includes(ext))return 'Choose a PDF, DOCX, PNG or JPG file.';
  if(file.size===0)return 'This file is empty. Please choose another file.';
  if(file.size>10*1024*1024)return 'The file exceeds 10 MB. Please choose a smaller file.';
  return null;
}
export function errorsForStep(d,step){
 const f=d.fields,e=[];
 const required=(key,label)=>{if(!String(f[key]||'').trim())e.push(label+' is required.');};
 if(step===0){[['name','Full name'],['email','Email'],['phone','Phone number'],['qualifications','Qualifications'],['designation','Designation'],['institution','Affiliated institution']].forEach(([k,l])=>required(k,l));if(f.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email))e.push('Enter a valid email address.');if(f.applicantIsPI==='No'){required('piName','Principal investigator name');required('piEmail','Principal investigator email');if(f.piEmail&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.piEmail))e.push('Enter a valid principal investigator email.');}}
 if(step===1){[['title','Study title'],['purpose','Research purpose'],['summary','Study summary'],['objectives','Objectives'],['design','Study design'],['area','Research area'],['resources','Requested MLCC support'],['startDate','Proposed start date'],['endDate','Proposed end date']].forEach(([k,l])=>required(k,l));if(f.startDate&&f.endDate&&f.endDate<f.startDate)e.push('The end date must follow the start date.');d.team.forEach((p,i)=>{if(!p.name?.trim()||!p.institution?.trim())e.push('Complete the name and institution for team member '+(i+1)+'.');});}
 if(step===2){if(!d.collaborators.length&&!d.suggest)e.push('Select an oncologist or request a recommendation.');d.collaborators.forEach(id=>{if(!f.contacted?.[id])e.push('Indicate whether you have contacted '+CONSULTANTS.find(c=>c.id===id)?.name+'.');});d.staff.forEach((p,i)=>{if(!p.name?.trim()||!p.email?.trim()||!p.role?.trim()||!p.contribution?.trim()||!p.contacted)e.push('Complete all details for additional staff member '+(i+1)+'.');else if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email))e.push('Enter a valid email for staff member '+(i+1)+'.');});}
 if(step===3){required('funding','Funding status');if(f.funding==='Funded'||f.funding==='Funding pending')required('sponsors','Sponsor or funder details');required('conflicts','Conflict of interest disclosure');}
 if(step===4){required('ethicsBody','Ethics approval body');required('ethicsRef','Ethics approval reference');required('ethicsDate','Ethics approval date');DOCUMENTS.filter(x=>x.required||(x.id==='consent'&&f.consentApplicable==='Yes')).forEach(doc=>{if(!d.documents[doc.id])e.push('Attach '+doc.name.toLowerCase()+'.');});if(f.ethicsExpiry&&f.ethicsExpiry<new Date().toISOString().slice(0,10))e.push('The ethics approval has expired. Upload a renewal or update the expiry date.');}
 return e;
}
export function allErrors(d){return STEPS.slice(0,5).flatMap((_,i)=>errorsForStep(d,i).map(message=>({step:i,message})));}
