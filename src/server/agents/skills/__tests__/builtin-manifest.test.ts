import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILTIN_SKILLS, BUILTIN_UPGRADE_HASHES } from '../builtin-manifest';

const EXAMPLES_DIR = join(process.cwd(), 'examples', 'skills');

/** 与 registry.ts::fileSha256 同口径：整文件字节的 SHA-256。 */
function fileSha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

describe('BUILTIN_UPGRADE_HASHES', () => {
  it('ingest-enricher 白名单含历次原版哈希（否则既有 vault 卡在旧版撞版本门）', () => {
    // 自动升级只替换 hash 精确匹配历史原版的 vault 副本；漏掉任一条，停在该版本的既有
    // vault 都会撞上流水线的 MIN_SKILL_VERSIONS 版本门，启动即 fail-fast。
    const V6_HASH = '80b59ca6cac1379537030d577a4802f25cbed8b050ff48bb6e1f3e60550c9a2d';
    const V7_HASH = '43c234261331d6d64b267e54cc19522e392f0723a599daa6d775a9f4e5fae7e7';
    expect(BUILTIN_UPGRADE_HASHES['ingest-enricher']).toContain(V6_HASH);
    expect(BUILTIN_UPGRADE_HASHES['ingest-enricher']).toContain(V7_HASH);
  });

  it('ingest-planner 白名单含 v3 原版哈希（v4 起产 difficulties，旧 vault 副本须能自动升级）', () => {
    const V3_HASH = '6496990fb016a53113e1305a1a611176547dc2b6b84e9c00a968a803df4c3234';
    expect(BUILTIN_UPGRADE_HASHES['ingest-planner']).toContain(V3_HASH);
  });

  it('ingest-planner 白名单含 v4 原版哈希（v5 起工具名改回 wiki.*，2026-09-16）', () => {
    const V4_HASH = 'dfc224b74361866e15a39b12621979e4403b72553d8e3376f117ec95d539aa77';
    expect(BUILTIN_UPGRADE_HASHES['ingest-planner']).toContain(V4_HASH);
  });

  it('ingest-writer 白名单含 v6 原版哈希（v7 起文本产出 + 难点定向）', () => {
    const V6_HASH = '61b83f548a11bc7460f9822bf9835fc0c1084829a380550a4c354d68cbb2fc94';
    expect(BUILTIN_UPGRADE_HASHES['ingest-writer']).toContain(V6_HASH);
  });

  it('2026-09-16 围栏独占行反例：五个写正文 skill 的改动前原版哈希都在白名单', () => {
    // 漏任一条，停在该版本的既有 vault 副本就不会自动升级，prompt 加固等于没做。
    const BEFORE = {
      'ingest-writer': '6b9cbb59e69798b257da6619b66c812d8dee1d793e7f86b0d32b3c920dbd7641', // v8
      'ingest-writer-outline': '83fafb587004e9bb681be06fd7d52860374df5ece412c17c2fe03344e871059b', // v3
      'ingest-writer-section': '2d92737c7a6d9d583db1a852271de95734d3aee4fbc7d5d5f7fcc8547082627c', // v2
      'ingest-enricher': 'fe5db8249ec600e5bbd55e9b4a63d441a6785b116392aef08d3efdd3c0c038fe', // v11
      'reenrich-supplement': 'c6f12a8cdaa0964d90616ce37cb06076f1af619e7a4aa1c94f5a86a388dcbb0d', // v2
    } as const;
    for (const [skillId, hash] of Object.entries(BEFORE)) {
      expect(BUILTIN_UPGRADE_HASHES[skillId as keyof typeof BEFORE], skillId).toContain(hash);
    }
  });

  it('2026-12-01 图位与核查：改动前原版哈希都在白名单', () => {
    const BEFORE = {
      'ingest-enricher': 'dc519c11b974b1265afb2837377a08cd382b9ab590d6a129da3021ea38053577', // v12
      'ingest-writer': 'ce3db93ef181e2e39eca8cdccf6970d6c1a2d151a1a7bd120dfd31ce4b1042b6', // v9
      'ingest-writer-section': '5a0f3a68d464196326c435a8a592aae636ee34bb0968517d3452faf194875237', // v3
    } as const;
    for (const [skillId, hash] of Object.entries(BEFORE)) {
      expect(BUILTIN_UPGRADE_HASHES[skillId as keyof typeof BEFORE], skillId).toContain(hash);
    }
  });

  it('2026-12-01 规格密度规则：改动前原版哈希都在白名单', () => {
    const BEFORE = {
      'ingest-writer': '12bd3a316003bd8b797663bfa08f0f2a75a9d0d504c657bc381cb3694212ced8', // v10
      'ingest-writer-section': 'eba6ee42ee1a1fc80b12ff7742a26e964d1db1fc62e53cc2fa984ceb5e2f8929', // v4
      'ingest-enricher': '6c8e70fc79638649e714940c01f9fb265a5acd966bc5be787942711e5417ce72', // v13
    } as const;
    for (const [skillId, hash] of Object.entries(BEFORE)) {
      expect(BUILTIN_UPGRADE_HASHES[skillId as keyof typeof BEFORE], skillId).toContain(hash);
    }
  });

  it('2026-12-01 存量页图位：reenrich-supplement v3 原版哈希在白名单', () => {
    expect(BUILTIN_UPGRADE_HASHES['reenrich-supplement']).toContain(
      'db5e1fcc1e4780acd7c7f17dd2ff160e0f7dbb380ff813784c47ca63d15f209e',
    );
  });

  it('2026-12-02 规格写法规则：改动前原版哈希都在白名单', () => {
    const BEFORE = {
      'ingest-writer': '3d119b914a0ad1bff2101769e6f21c467eb9d22c25d2e3d02f8d73acba901742', // v11
      'ingest-writer-section': 'd84f8881395a1898e7aca724dbafb8a50e47cd9e501e60915c86b3ad79e9fc3e', // v5
      'reenrich-supplement': 'ac5844c0bd6de60dcb59e45d4b6ff31d764e04cb3caa8d7fbe8b91d1d1c8a676', // v4
      'ingest-enricher': 'c7810c6c615ec8eb972ef2ecde2ed74582ed85895e2ce3db3876d5e46b16a689', // v14
    } as const;
    for (const [skillId, hash] of Object.entries(BEFORE)) {
      expect(BUILTIN_UPGRADE_HASHES[skillId as keyof typeof BEFORE], skillId).toContain(hash);
    }
  });

  it('当前模板自身的哈希不得出现在升级白名单里（否则每次启动都自我替换）', () => {
    for (const [skillId, filename] of Object.entries(BUILTIN_SKILLS)) {
      const current = fileSha256(join(EXAMPLES_DIR, filename));
      const whitelist = BUILTIN_UPGRADE_HASHES[skillId as keyof typeof BUILTIN_SKILLS] ?? [];
      expect(whitelist, `${skillId} 的当前版本哈希被误列为历史原版`).not.toContain(current);
    }
  });
});

it('从原有内置教学模板升级时只认已知文件摘要', () => {
  const before = {
    'ingest-planner': 'c13ea02499fe0da14b2748eb20bf9f5b70ff4304160cbec77ee8e28519dbab36',
    'ingest-writer': '0df177d1655a1c5a5885a92f9f4a2a4f1a6a506daee40bd422aa411a7cd3e5a0',
    'ingest-writer-outline': 'a488bf0ec82d438c78258bff951fb5efd65e0bdb184c88c44b4ec0f402d5b066',
    'ingest-writer-section': '9ddd0114fbcbacb79ba9677ab30bf3ae545496e77792fb596dc7de982b318e0e',
    'ingest-enricher': '79d4bfc00ff1e7c3fb2017951ff1f4f1fe3c90d48b00bc25fbb2e78fa0464560',
    'reenrich-supplement': '7b7f5962c9f159d6bd77c91e45c9e3f6994553aee239de3021a09ad05680fba7',
    'ingest-verifier': '95b73af2271832d3db01a65fa291290ed1643ef6ea93ff6936063e8ea90cd362',
  } as const;
  for (const [id, hash] of Object.entries(before)) {
    expect(BUILTIN_UPGRADE_HASHES[id as keyof typeof before], id).toContain(hash);
  }
});

it('增益 v16 旧原版可自动接收学习关系模板', () => {
  expect(BUILTIN_UPGRADE_HASHES['ingest-enricher']).toContain('d13244452c3a705784b980e9b96b8525b42b0187935a9d00c67bc3e48de3db10');
});

it('采集保真更新只登记前一版未修改的四个模板', () => {
  expect(BUILTIN_UPGRADE_HASHES['ingest-writer']).toContain('2741646035d7a30d08ef5b2e0d715efa66477a0b8698e5b0d583b5896e6dee16');
  expect(BUILTIN_UPGRADE_HASHES['ingest-writer-outline']).toContain('470024e0c2af17ef283b649a78c107b7566341fda9507ca9acdcce08bd47ec52');
  expect(BUILTIN_UPGRADE_HASHES['ingest-writer-section']).toContain('4cddc6d0bc6a41e728772cb14a2636dbaf3b85a1de7c7b44d80d14bc5afe9b98');
  expect(BUILTIN_UPGRADE_HASHES['ingest-enricher']).toContain('4dafca91b89fda7fa3681ee24343f4d2acd8e35955b921b5bfbd1d9fb92387e8');
});

it('复采优化允许从上一版原装模板升级', () => {
  const before = {
    'ingest-planner': 'd3cca91551d014b0802f1bd0129e666a93595004cb6dd5c49c70eb11b4d320b7',
    'ingest-writer': '2413aca85bdf339107ee0aa291af78e206e0b8ea1749d53055d63e0349ba408b',
    'ingest-writer-outline': '74cc6a48ed9664651238fa0c4341129b1d036245984e7afb74b1732629b82782',
    'ingest-writer-section': 'daa7307494bd85150c483d4bc205a3a1969e465b492ca2ed1db84361971ce225',
    'ingest-enricher': 'f91f2b30eb071990855bbc9495ab78aa87301359ff8badd3d501696645fa8765',
    'ingest-verifier': '10aafc57934a3aebcb26e6d4463cf92a1fe1ebfc153e0971069976970168d0e9',
    'ingest-verifier-triage': 'a7e9aa9a1510b1ea70a5de87262f0b3209a49072f79c11b8a27a87d016dd3768',
    'ingest-verifier-apply': '1df938180a4202996f25bb769436c674552d6e66eb28ca70d0ea39d844c26dec',
  } as const;
  for (const [id, hash] of Object.entries(before)) {
    expect(BUILTIN_UPGRADE_HASHES[id as keyof typeof before], id).toContain(hash);
  }
});

it('同一分支中先前安装的写作模板可以升级到补充先修说明的版本', () => {
  const previous = {
    'ingest-writer': '88ac9dd8e45932484538ea1433c1a41d4d5d3e9fcabbe4f01198cdced59f9a9c',
    'ingest-writer-outline': 'b4419f04cd6308c048204ab49f9d1d22a6b24ea35d3011f04e8f2c68b7799c32',
    'ingest-writer-section': 'b9c70cc3576b540d8295ad217197a9b012dc401211e8245bf92ec97665877232',
    'ingest-enricher': '96187b49461ca172b2655a55e67c13bf1f7edbeac2cf8eff61db1c70d22710ca',
  } as const;
  for (const [id, hash] of Object.entries(previous)) {
    expect(BUILTIN_UPGRADE_HASHES[id as keyof typeof previous], id).toContain(hash);
  }
});

it('教学步骤与归因改动可从上一版原装模板升级', () => {
  const before = {
    'ingest-planner': '4d9d1d210f7a44b778eeee85567fe0e1b7c83cefda7c22f59a679ba37a0ab5be',
    'ingest-writer-outline': '363c34c4fb633364f69da048df3ba1162aca374053035fd46b1ab8947a82ac3e',
    'ingest-writer': 'f2a4eef6c8f67d997179df8cc05365b7fcd5b771b9b9f2b5675759742dccec90',
    'ingest-writer-section': '63d811b1dc8b1932773ab3712df8d175755f864544fdfd097f6d76d145c87e74',
    'ingest-enricher': '499e4c97b96cb5fbb7d20bd2ef7e6950fbf7adef8c8b9a679405f7f28105e233',
    'ingest-verifier': '658556a9250dba0267400295a13d6bcf83a796f5e4c3dd8569137c4c00806220',
    'ingest-verifier-triage': 'e96f0a24c33032ef5a207751c70d2894aa383d59c2e6d6c527ee7adbc084e6a6',
    'ingest-verifier-apply': '6094f38e03afe25e8d86139dd90f5f3aab6a3c46b91045158f459c46bfd32fc9',
  } as const;
  for (const [id, hash] of Object.entries(before)) {
    expect(BUILTIN_UPGRADE_HASHES[id as keyof typeof before], id).toContain(hash);
  }
});

it('推导范围与原始链接调整兼容首轮原装模板', () => {
  const before = {
    'ingest-planner': 'b89cd31fd861f34bc7876d33eb8a81a62621c0fe3825acc19fe2f6865692cad8',
    'ingest-writer-outline': 'a3d98935812a48bc5d664f509701335e33bcc204327243d88e6cd76fab0bad5d',
    'ingest-writer': 'b8d66706161af7c1d886627e010a5a1197c5eed8242fa4964c54df43585c11c1',
    'ingest-writer-section': '73bb0777aa887ad798dbf494e9af685f778070634b3b8775195c8892b4d36b32',
    'ingest-enricher': 'b04f6faffde4c30adacbbfade4e6c2083747ab7e7d191c992bc9e1ec883adba3',
    'ingest-verifier': '7161f3c45c31dc53c25b21990884baada69848bd6cbcd442c738feee248ee4ba',
    'ingest-verifier-triage': 'e047ce121b393eab1f93b79424528e90b291beb4efd4b68de89dfb13de7e8353',
  } as const;
  for (const [id, hash] of Object.entries(before)) {
    expect(BUILTIN_UPGRADE_HASHES[id as keyof typeof before], id).toContain(hash);
  }
});

it('首引分工支持从追加轮的原装大纲和分节模板升级', () => {
  expect(BUILTIN_UPGRADE_HASHES['ingest-writer-outline']).toContain('0b2caf174194bb03e93157ea20fd46d229b2e854b6a40d7ad59f1eaa2214f1e7');
  expect(BUILTIN_UPGRADE_HASHES['ingest-writer-section']).toContain('a2a7ec8c11f74e581dc081de20ee3ab2afcbff5c53646f9e64e9a80aac42cd2d');
});
