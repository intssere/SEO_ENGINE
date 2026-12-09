/**
 * UGP-4.7 provider-free baseline commit → tree → original blob membership proof.
 * Evidence remains caller supplied and never grants GitHub access or certification.
 */
import { createHash } from "node:crypto";
import { reviewUGP47ReadChainWithBlob } from "./ugp-4-7-read-blob-cross-evidence.js";

const MAX_JSON=262144, MAX_OBJECT=65536;
type Obj=Record<string,unknown>;
const oid=/^[0-9a-f]{40}$/;
const exact=(v:unknown,k:readonly string[]):v is Obj=>
  v!==null&&typeof v==="object"&&!Array.isArray(v)&&
  Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const fail=(issue:string)=>Object.freeze({
  status:"INCOMPLETE_OR_UNSAFE" as const,issues:Object.freeze([issue]),
  gitReadAuthorized:false as const,gitWriteAuthorized:false as const,
  mergeAuthorized:false as const,deploymentAuthorized:false as const,
  independentlyCertified:false as const
});
function parse(x:unknown):Obj{
  if(typeof x!=="string"||!x.length||x.length>MAX_JSON||Buffer.byteLength(x,"utf8")>MAX_JSON)
    throw Error("invalid_json");
  const v:unknown=JSON.parse(x);
  if(!exact(v,Object.keys(v!==null&&typeof v==="object"&&!Array.isArray(v)?v:{}))||
     JSON.stringify(v)!==x)throw Error("noncanonical_json");
  return v;
}
function decode(x:unknown):Buffer{
  if(typeof x!=="string"||x.length>Math.ceil(MAX_OBJECT/3)*4||x.length%4!==0||
     !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(x))
    throw Error("invalid_base64");
  const b=Buffer.from(x,"base64");
  if(!b.length||b.length>MAX_OBJECT||b.toString("base64")!==x)
    throw Error("invalid_object_bytes");
  return b;
}
const gitOid=(kind:"commit"|"tree",b:Buffer)=>createHash("sha1")
  .update(Buffer.concat([Buffer.from(kind+" "+b.length+"\0"),b])).digest("hex");
type Entry={mode:string;name:string;sha:string};
function entries(b:Buffer):Entry[]{
  let offset=0;
  const found:Entry[]=[],seen=new Set<string>();
  while(offset<b.length){
    const space=b.indexOf(32,offset),nul=space<0?-1:b.indexOf(0,space+1);
    if(space<0||nul<0||nul+21>b.length)throw Error("truncated_entry");
    const mode=b.subarray(offset,space).toString("ascii");
    const rawName=b.subarray(space+1,nul),name=rawName.toString("utf8");
    if(!Buffer.from(name,"utf8").equals(rawName)||
       !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name)||
       name==="."||name===".."||name===".git"||
       !["40000","100644"].includes(mode)||seen.has(name))
      throw Error("ambiguous_or_unsupported_entry");
    seen.add(name);
    found.push({mode,name,sha:b.subarray(nul+1,nul+21).toString("hex")});
    if(found.length>1024)throw Error("tree_too_large");
    offset=nul+21;
  }
  return found;
}
/**
 * proofJSON ordered fields:
 * {repositoryId,baseSha,path,rawCommitBase64,trees:[{oid,contentBase64},...]}
 * Supports a simple UTF-8 one-parent commit only. Every tree object must be
 * supplied in sequence from root to leaf. SHA-1 is a Git OID, not a signature.
 */
export function attestUGP47OfflineBaselineMembership(
  chainJSON:unknown,blobJSON:unknown,proofJSON:unknown
){
  try{
    const cross=reviewUGP47ReadChainWithBlob(chainJSON,blobJSON);
    if(cross.status!=="STRUCTURALLY_CONSISTENT_UNVERIFIED")
      return fail("invalid_original_blob_chain");
    const chain=parse(chainJSON),proof=parse(proofJSON);
    if(!exact(proof,["repositoryId","baseSha","path","rawCommitBase64","trees"])||
       !exact(chain.read,["repositoryId","baseRef","baseSha","path","mode","blobSha","contentDigest"])||
       proof.repositoryId!==chain.read.repositoryId||
       proof.baseSha!==chain.read.baseSha||proof.path!==chain.read.path||
       typeof proof.path!=="string"||!Array.isArray(proof.trees))
      return fail("baseline_identity_mismatch");
    const commit=decode(proof.rawCommitBase64);
    if(commit.includes(0)||!Buffer.from(commit.toString("utf8"),"utf8").equals(commit)||
       gitOid("commit",commit)!==chain.read.baseSha)
      return fail("baseline_commit_preimage_mismatch");
    const text=commit.toString("utf8"),divider=text.indexOf("\n\n");
    if(divider<0)return fail("invalid_baseline_commit");
    const headers=text.slice(0,divider).split("\n");
    if(headers.length!==4||!/^tree [0-9a-f]{40}$/.test(headers[0]??"")||
       !/^parent [0-9a-f]{40}$/.test(headers[1]??"")||
       !/^author [^\r\n]{1,512}$/.test(headers[2]??"")||
       !/^committer [^\r\n]{1,512}$/.test(headers[3]??""))
      return fail("unsupported_baseline_commit_headers");
    const parts=proof.path.split("/");
    if(parts.length===0||parts.length>10||proof.trees.length!==parts.length)
      return fail("missing_baseline_tree_levels");
    let expected=headers[0]!.slice(5);
    for(let i=0;i<parts.length;i++){
      const node:unknown=proof.trees[i];
      if(!exact(node,["oid","contentBase64"])||
         typeof node.oid!=="string"||!oid.test(node.oid)||node.oid!==expected)
        return fail("baseline_tree_oid_drift");
      const tree=decode(node.contentBase64);
      if(gitOid("tree",tree)!==expected)return fail("baseline_tree_preimage_mismatch");
      const hits=entries(tree).filter(e=>e.name===parts[i]);
      if(hits.length!==1)return fail("missing_baseline_path");
      const hit=hits[0]!;
      if(hit.mode!==(i===parts.length-1?"100644":"40000"))
        return fail("baseline_file_mode_mismatch");
      expected=hit.sha;
    }
    if(expected!==chain.read.blobSha)
      return fail("original_blob_not_in_baseline_tree");
    return Object.freeze({
      status:"STRUCTURALLY_CONSISTENT_UNVERIFIED" as const,
      issues:Object.freeze([] as string[]),baseSha:chain.read.baseSha as string,
      path:proof.path as string,originalBlobSha:expected,
      treeDepth:parts.length,
      gitReadAuthorized:false as const,gitWriteAuthorized:false as const,
      mergeAuthorized:false as const,deploymentAuthorized:false as const,
      independentlyCertified:false as const
    });
  }catch{return fail("uninspectable_baseline_membership_evidence");}
}
