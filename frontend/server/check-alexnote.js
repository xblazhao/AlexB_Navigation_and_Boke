import {createHash, createPublicKey, verify} from 'node:crypto';
import {readFileSync, readdirSync, existsSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

/** 校验即将随博客发布的客户端。只读取公钥，不在服务器上签名。 */
export function checkRelease(directory) {
    const root = resolve(directory);
    const key = JSON.parse(readFileSync(new URL('./alexnote-key.json',import.meta.url)));
    const pub = createPublicKey({format:'jwk',key:{kty:'RSA',
        n:Buffer.from(key.modulus,'base64').toString('base64url'),
        e:Buffer.from(key.exponent,'base64').toString('base64url')}});
    // 清单外层装着签名和编码后的内容。Base64 只负责传输字节，是否可信要看下面的签名校验。
    const envelope = JSON.parse(readFileSync(join(root,'latest.json')));
    const payload = Buffer.from(envelope.payload,'base64');
    assert(verify('sha256',payload,pub,Buffer.from(envelope.signature,'base64')),'AlexNote 更新签名无效');
    const release = JSON.parse(payload);
    assert(release.product==='AlexNote' && release.platform==='windows-x64' && release.schema===1);
    assert(/^\d+\.\d+\.\d+$/.test(release.version) && /^[a-f0-9]{64}$/.test(release.sha256));
    const filename = 'AlexNote-'+release.version+'-'+release.sha256+'.zip';
    assert.deepEqual(readdirSync(root).sort(),[filename,'latest.json'].sort(),'更新目录只允许包含清单和对应的便携包');
    // 清单通过检查还不够：再读实际下载包，核对文件大小和摘要，避免页面发布了不匹配的版本。
    const bytes = readFileSync(join(root,filename));
    assert(bytes.length===release.size && bytes.length>0 && bytes.length<=268435456);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),release.sha256,'AlexNote 安装包已损坏');
    return {filename,...release};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
    const [dir,compare]=process.argv.slice(2);
    if(!dir || !existsSync(dir))throw Error('找不到 AlexNote 发布目录');
    const release=checkRelease(dir);
    if(compare)assert.deepEqual(checkRelease(compare),release,'前端构建目录与发布目录版本不同，请重新构建博客。');
    console.log(release.filename);
}
