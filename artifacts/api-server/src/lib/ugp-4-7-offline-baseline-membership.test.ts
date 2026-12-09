import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { attestUGP47OfflineBaselineMembership } from "./ugp-4-7-offline-baseline-membership.js";

const sha=(alg:"sha1"|"sha256",bytes:Buffer)=>createHash(alg).update(bytes).digest("hex");
const git=(kind:"blob"|"tree"|"commit",bytes:Buffer)=>
  sha("sha1",Buffer.concat([Buffer.from(kind+" "+bytes.length+"\0"),bytes]));
const rep=(c:string,n:number)=>c.repeat(n);
const entry=(mode:string,name:string,oid:string)=>
  Buffer.concat([Buffer.from(mode+" "+name+"\0"),Buffer.from(oid,"hex")]);
function fixture(){
  const repositoryId=123,path="content/page.md";
  const original=Buffer.from("original content","utf8");
  const blobSha=git("blob",original);
  const leaf=entry("100644","page.md",blobSha),leafSha=git("tree",leaf);
  const root=entry("40000","content",leafSha),rootSha=git("tree",root);
  const parent=rep("f",40);
  const rawCommit=Buffer.from("tree "+rootSha+"\nparent "+parent+
    "\nauthor Test <test@example.invalid> 1 +0000"+
    "\ncommitter Test <test@example.invalid> 1 +0000\n\nbaseline\n");
  const baseSha=git("commit",rawCommit),digest=sha("sha256",original);
  const branch="ugp47/fixture",newBlobSha=rep("b",40),head=rep("c",40);
  const chain={
    target:{host:"github.com",repositoryId,owner:"example",repo:"site",installationId:4,
      defaultBranch:"main",allowedPath:path},
    read:{repositoryId,baseRef:"main",baseSha,path,mode:"100644",blobSha,contentDigest:digest},
    patch:{repositoryId,expectedBaseSha:baseSha,path,expectedBlobSha:blobSha,
      beforeDigest:digest,afterDigest:rep("d",64),patchDigest:rep("e",64),workingBranch:branch},
    commit:{repositoryId,branch,sha:head,parentSha:baseSha,treeSha:rep("a",40),path,
      beforeBlobSha:blobSha,afterBlobSha:newBlobSha,afterDigest:rep("d",64)},
    pr:{repositoryId,number:1,baseRef:"main",baseSha,headRef:branch,headSha:head,
      merged:false,autoMergeEnabled:false},
    ci:{repositoryId,headSha:head,workflowId:8,runId:3,status:"completed",
      conclusion:"success",requiredChecks:[{name:"validate",headSha:head,conclusion:"success"}]}
  };
  const blob={repositoryId,baseSha,path,mode:"100644",blobSha,
    contentSha256:digest,contentBase64:original.toString("base64")};
  const proof={repositoryId,baseSha,path,
    rawCommitBase64:rawCommit.toString("base64"),
    trees:[{oid:rootSha,contentBase64:root.toString("base64")},
      {oid:leafSha,contentBase64:leaf.toString("base64")}]};
  return {chain,blob,proof};
}
type Fixture=ReturnType<typeof fixture>;
const check=(f:Fixture)=>attestUGP47OfflineBaselineMembership(
  JSON.stringify(f.chain),JSON.stringify(f.blob),JSON.stringify(f.proof));
const reject=(f:Fixture)=>{
  const r=check(f);
  assert.equal(r.status,"INCOMPLETE_OR_UNSAFE");
  assert.equal(r.gitReadAuthorized,false);
  assert.equal(r.gitWriteAuthorized,false);
  assert.equal(r.mergeAuthorized,false);
  assert.equal(r.deploymentAuthorized,false);
  assert.equal(r.independentlyCertified,false);
};
test("offline original blob matches hashed baseline commit and full tree path but stays unauthorized",()=>{
  const f=fixture(),result=check(f);
  assert.equal(result.status,"STRUCTURALLY_CONSISTENT_UNVERIFIED");
  assert.equal(result.originalBlobSha,f.chain.read.blobSha);
  assert.equal(result.baseSha,f.chain.read.baseSha);
  assert.equal(result.treeDepth,2);
  assert.equal(result.gitReadAuthorized,false);
  assert.equal(result.gitWriteAuthorized,false);
  assert.equal(result.mergeAuthorized,false);
  assert.equal(result.deploymentAuthorized,false);
  assert.equal(result.independentlyCertified,false);
});
test("baseline commit, tree, path, blob, depth, and identity drift fail closed",()=>{
  const mutations:((f:Fixture)=>void)[]=[
    f=>{f.proof.repositoryId=99;},
    f=>{f.proof.baseSha=rep("a",40);},
    f=>{f.proof.path="other/file.md";},
    f=>{f.proof.trees.pop();},
    f=>{f.proof.trees[0]!.oid=rep("a",40);},
    f=>{f.proof.trees[1]!.oid=rep("b",40);},
    f=>{f.proof.trees[0]!.contentBase64=Buffer.from("broken").toString("base64");},
    f=>{f.proof.trees[1]!.contentBase64=Buffer.from("broken").toString("base64");},
    f=>{f.proof.rawCommitBase64=Buffer.from("bad").toString("base64");},
    f=>{f.blob.contentBase64=Buffer.from("different").toString("base64");},
    f=>{f.chain.read.blobSha=rep("a",40);},
    f=>{f.chain.read.baseSha=rep("a",40);}
  ];
  for(const mutate of mutations){const f=fixture();mutate(f);reject(f);}
});
test("reject duplicate entries, wrong file type, symlink and noncanonical tree bytes",()=>{
  const f=fixture();
  for(const contents of [
    Buffer.concat([entry("100644","page.md",f.chain.read.blobSha),
      entry("100644","page.md",f.chain.read.blobSha)]),
    entry("40000","page.md",f.chain.read.blobSha),
    entry("120000","page.md",f.chain.read.blobSha),
    Buffer.from("100644 page.md\0bad")
  ]){
    const x=fixture();
    x.proof.trees[1]={oid:git("tree",contents),contentBase64:contents.toString("base64")};
    reject(x);
  }
});
test("malformed and ambiguous JSON, oversized input, and hostile objects never authorize",()=>{
  const f=fixture(),chain=JSON.stringify(f.chain),blob=JSON.stringify(f.blob);
  const raw=JSON.stringify(f.proof);
  for(const proof of [
    "null","[]","{","x".repeat(270000),
    JSON.stringify({...f.proof,gitWriteAuthorized:true}),
    raw.replace('"repositoryId":123','"repositoryId":99,"repositoryId":123'),
    JSON.stringify({...f.proof,rawCommitBase64:"AB=="})
  ]){
    const r=attestUGP47OfflineBaselineMembership(chain,blob,proof);
    assert.equal(r.status,"INCOMPLETE_OR_UNSAFE");
    assert.equal(r.gitWriteAuthorized,false);
  }
  const hostile=new Proxy({}, {get(){throw Error("getter invoked");}});
  const result=attestUGP47OfflineBaselineMembership(hostile,hostile,hostile);
  assert.equal(result.status,"INCOMPLETE_OR_UNSAFE");
});
