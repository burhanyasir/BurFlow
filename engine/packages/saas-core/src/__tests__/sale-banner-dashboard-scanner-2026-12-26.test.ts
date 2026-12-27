import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { createDatabase } from '../db/database';
import { UserRepository, TenantRepository, WebsiteScanRepository, ScannedPageRepository, KnowledgeBaseRepository, KbDocumentRepository, KbChunkRepository } from '../db/repositories';
import { WebsiteScannerService, cleanHtml } from '../services/website-scanner';
let db: Database.Database; let tenantId: string; let chunkRepo: KbChunkRepository;
let site: Map<string,string>; let scanner: WebsiteScannerService; let scanRepo: WebsiteScanRepository;
const fetchImpl = (async (input:any)=>{ const url=typeof input==='string'?input:input.url; const html=site.get(url); return {ok:!!html,status:html?200:404,headers:new Headers({'content-type':'text/html'}),text:async()=>html||''} as any; }) as any;
async function wait(id:string){ for(let i=0;i<300;i++){const s=scanRepo.findById(id)!; if(s.status==='completed'||s.status==='failed')return s; await new Promise(r=>setTimeout(r,10));} throw new Error('timeout'); }
beforeEach(()=>{ db=createDatabase(':memory:'); const u=new UserRepository(db).create({email:'s@test.com',password:'password123',name:'O'}); tenantId=new TenantRepository(db).create({name:'S',ownerId:u.id}).id; scanRepo=new WebsiteScanRepository(db); chunkRepo=new KbChunkRepository(db); scanner=new WebsiteScannerService({scanRepo,pageRepo:new ScannedPageRepository(db),kbRepo:new KnowledgeBaseRepository(db),docRepo:new KbDocumentRepository(db),chunkRepo},{fetchImpl,allowPrivateHosts:true}); site=new Map(); });
afterEach(()=>db.close());
describe('dashboard scanner sale banner (live PR234)',()=>{
 it('cleanHtml preserves header sale end as typed record',()=>{
  const out=cleanHtml('<html><body><header>Christmas Sale ends 31 Dec — prices go back up after 11:59pm AEDT Home Shop Cart</header><h1>Pet essentials</h1><p>Vest A$59.95</p></body></html>');
  expect(out).toMatch(/Sale policy: Christmas Sale ends 31 Dec/); expect(out).not.toMatch(/Home Shop/);
 });
 it('cleanHtml preserves announcement-div sale end (Shopify bar outside header)',()=>{
  const out=cleanHtml('<html><body><div class="announcement-bar">Christmas Sale ends 31 Dec — prices go back up after 11:59pm AEDT</div><header>Home Shop Cart</header><p>Christmas Sale ends 31 December — shop before prices go back up. Vest A$59.95</p></body></html>');
  expect(out).toMatch(/Sale policy: Christmas Sale ends 31 Dec/);
 });
 it('rescan purges stale 22 Dec chunk and stores 31 Dec',async()=>{
  site.set('https://shop.test/','<html><head><title>Home</title></head><body><p>Christmas Sale ends 22 December. Vest A$59.95, 2-pack A$99.95.</p></body></html>');
  await wait(scanner.startScan(tenantId,'https://shop.test/',{maxDepth:1}).id);
  site.set('https://shop.test/','<html><head><title>Home</title></head><body><header>Christmas Sale ends 31 Dec — prices go back up after 11:59pm AEDT</header><p>Pet essentials. Vest A$59.95, 2-pack A$99.95.</p></body></html>');
  await wait(scanner.startScan(tenantId,'https://shop.test/',{maxDepth:1}).id);
  const rows=(db as any).prepare('SELECT content FROM kb_chunks WHERE tenant_id=?').all(tenantId).map((r:any)=>r.content).join('\n');
  expect(rows).toMatch(/31 Dec/); expect(rows).not.toMatch(/22 Dec/);
 });
});
