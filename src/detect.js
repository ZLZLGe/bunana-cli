import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import { toolFor } from './catalog.js'
const run=promisify(execFile)
export async function detect(ctx,id) {
  const {bin}=toolFor(id)
  const env=ctx.preview ? {PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,HOME:ctx.home,USERPROFILE:ctx.home,NO_COLOR:'1'} : process.env
  if(ctx.preview) fs.mkdirSync(ctx.home,{recursive:true,mode:0o700})
  const command=process.platform==='win32'?'cmd.exe':bin
  const args=process.platform==='win32'?['/d','/c',bin,'--version']:['--version']
  try{
    const {stdout}=await run(command,args,{cwd:ctx.home,env,timeout:3000,maxBuffer:16000,windowsHide:true})
    return stdout.match(/\b(\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?)/)?.[1] || '未知版本'
  }catch{return null}
}
