export const BUILTIN_SKILLS = {
  'ingest-chunk-summarizer': 'ingest-chunk-summarizer.md',
  'ingest-enricher': 'ingest-enricher.md',
  'ingest-planner': 'ingest-planner.md',
  'ingest-verifier-apply': 'ingest-verifier-apply.md',
  'ingest-verifier-triage': 'ingest-verifier-triage.md',
  'ingest-verifier': 'ingest-verifier.md',
  'ingest-writer': 'ingest-writer.md',
  'ingest-writer-outline': 'ingest-writer-outline.md',
  'ingest-writer-section': 'ingest-writer-section.md',
  'reenrich-supplement': 'reenrich-supplement.md',
} as const;

export type BuiltinSkillId = keyof typeof BUILTIN_SKILLS;

export const BUILTIN_UPGRADE_HASHES: Partial<Record<BuiltinSkillId, readonly string[]>> = {
  'ingest-verifier-triage': [
    'e047ce121b393eab1f93b79424528e90b291beb4efd4b68de89dfb13de7e8353', // v7 原版
    'e96f0a24c33032ef5a207751c70d2894aa383d59c2e6d6c527ee7adbc084e6a6', // v6 原版
    'a7e9aa9a1510b1ea70a5de87262f0b3209a49072f79c11b8a27a87d016dd3768', // v5 原版
    'e35655d5dec79c0568e8091d0095af7f641d8576622f08867123eee6f23527ef', // v4 原版
    'da85463520eaf7b89a3f9847d42d29c2a929ceb5b7e3685678a5234c9af243fa', // v3 原版
    '64f316177410e78718d1b0e017f99335b93a5a5b6bc79fd115ef0714ba217817', // v2 原版
  ],
  'ingest-verifier-apply': [
    '6094f38e03afe25e8d86139dd90f5f3aab6a3c46b91045158f459c46bfd32fc9', // v5 原版
    '1df938180a4202996f25bb769436c674552d6e66eb28ca70d0ea39d844c26dec', // v4 原版
    '4e703bbc2072364a2ae308bb980695f235810727e0c6c06e937ee3f7b4d44b6f', // v3 原版
  ],
  'ingest-verifier': [
    '7161f3c45c31dc53c25b21990884baada69848bd6cbcd442c738feee248ee4ba', // v10 原版
    '658556a9250dba0267400295a13d6bcf83a796f5e4c3dd8569137c4c00806220', // v9 原版
    '10aafc57934a3aebcb26e6d4463cf92a1fe1ebfc153e0971069976970168d0e9', // v8 原版
    'ef4461705855d4f57f54778b0ca9e6544fcca444a65d59bcea32fa3706d2f350', // v7 原版
    'b344473d4ab0b813a21174a219688cbc7fd96620c3a9d83edce8c02b7737606e', // v6 原版
    '1263822aaf437deba3171f53cee55e1e2a53bd9f06cddfb23f8561fc7eb96033', // v5 原版
    'c04287c11e47a4fd8e74950d2e334300cfe6bd2f14135320eac2c7e80df8afeb', // v4 原版
    'a9cf78eb4c3814053c4beee13b63fab2fdeec6714b318029b105fc7c8d487bb8', // v3 原版
    '95b73af2271832d3db01a65fa291290ed1643ef6ea93ff6936063e8ea90cd362', // v2 原版
  ],
  'ingest-planner': [
    'b89cd31fd861f34bc7876d33eb8a81a62621c0fe3825acc19fe2f6865692cad8', // v8 原版
    '4d9d1d210f7a44b778eeee85567fe0e1b7c83cefda7c22f59a679ba37a0ab5be', // v7 原版
    'd3cca91551d014b0802f1bd0129e666a93595004cb6dd5c49c70eb11b4d320b7', // v6 原版
    'c13ea02499fe0da14b2748eb20bf9f5b70ff4304160cbec77ee8e28519dbab36', // v5 原版
    // v3 原版（v4 起每页标注概念难点 difficulties，难点锚定重构 P1）
    '6496990fb016a53113e1305a1a611176547dc2b6b84e9c00a968a803df4c3234',
    // v4 原版（v5 起规则 2 的工具名从重命名前的 vault.* 改回 wiki.*，并注明 ingest 侧是子串匹配，2026-09-16）
    'dfc224b74361866e15a39b12621979e4403b72553d8e3376f117ec95d539aa77',
  ],
  'ingest-writer': [
    'b8d66706161af7c1d886627e010a5a1197c5eed8242fa4964c54df43585c11c1', // v17 原版
    'f2a4eef6c8f67d997179df8cc05365b7fcd5b771b9b9f2b5675759742dccec90', // v16 原版
    '88ac9dd8e45932484538ea1433c1a41d4d5d3e9fcabbe4f01198cdced59f9a9c', // v15 原版
    '2413aca85bdf339107ee0aa291af78e206e0b8ea1749d53055d63e0349ba408b', // v14 原版
    '2741646035d7a30d08ef5b2e0d715efa66477a0b8698e5b0d583b5896e6dee16', // v13 原版
    '0df177d1655a1c5a5885a92f9f4a2a4f1a6a506daee40bd422aa411a7cd3e5a0', // v12 原版
    // v6 原版（v7 起文本产出 + 难点定向讲解，entry 由 orchestrator 组装，P1）
    '61b83f548a11bc7460f9822bf9835fc0c1084829a380550a4c354d68cbb2fc94',
    // v7 原版（v8 起明令数学定界符只用 `$…$` / `$$…$$`，2026-09-15）
    '9f130b2451ebcaf74d03a47eea9aff99c922ce1b029834db4c67478ac9342983',
    // v8 原版（v9 起要求 `$$` 围栏独占一行，点名 `$$\begin{aligned}` 反例，2026-09-16）
    '6b9cbb59e69798b257da6619b66c812d8dee1d793e7f86b0d32b3c920dbd7641',
    // v9 原版（v10 起由 writer 逐处留图位并写逐项规格，禁止字符画模拟空间结构，2026-12-01）
    'ce3db93ef181e2e39eca8cdccf6970d6c1a2d151a1a7bd120dfd31ce4b1042b6',
    // v10 原版（v11 起图位加规格密度规则：≤5 条、≈6 个标记、短标签、解释回正文，2026-12-01）
    '12bd3a316003bd8b797663bfa08f0f2a75a9d0d504c657bc381cb3694212ced8',
    // v11 原版（v12 起规格写法规则：实物画法 + 数量、一种定位约定、只数一种标记；成熟文本记法不换图，2026-12-02）
    '3d119b914a0ad1bff2101769e6f21c467eb9d22c25d2e3d02f8d73acba901742',
  ],
  'ingest-writer-outline': [
    '0b2caf174194bb03e93157ea20fd46d229b2e854b6a40d7ad59f1eaa2214f1e7', // v10 原版
    'a3d98935812a48bc5d664f509701335e33bcc204327243d88e6cd76fab0bad5d', // v9 原版
    '363c34c4fb633364f69da048df3ba1162aca374053035fd46b1ab8947a82ac3e', // v8 原版
    'b4419f04cd6308c048204ab49f9d1d22a6b24ea35d3011f04e8f2c68b7799c32', // v7 原版
    '74cc6a48ed9664651238fa0c4341129b1d036245984e7afb74b1732629b82782', // v6 原版
    '470024e0c2af17ef283b649a78c107b7566341fda9507ca9acdcce08bd47ec52', // v5 原版
    'a488bf0ec82d438c78258bff951fb5efd65e0bdb184c88c44b4ec0f402d5b066', // v4 原版
    // v1 原版（v2 起 runningExample 由 type union 改为 string+空串语义——anthropic strict schema 拒绝数组式 type，P4 S1 补跑发现）
    'ac2205643df5c99c9f143ac5656574cfc2a59b96c140259bcf52edcf27d888d4',
    // v2 原版（v3 起明令数学定界符只用 `$…$` / `$$…$$`，2026-09-15）
    'b47e55ea3d6204d8c1c50012c5e94560c600a414a471c8a2226a55ec3ee0af34',
    // v3 原版（v4 起要求 `$$` 围栏独占一行，2026-09-16）
    '83fafb587004e9bb681be06fd7d52860374df5ece412c17c2fe03344e871059b',
  ],
  'ingest-writer-section': [
    'a2a7ec8c11f74e581dc081de20ee3ab2afcbff5c53646f9e64e9a80aac42cd2d', // v12 原版
    '73bb0777aa887ad798dbf494e9af685f778070634b3b8775195c8892b4d36b32', // v11 原版
    '63d811b1dc8b1932773ab3712df8d175755f864544fdfd097f6d76d145c87e74', // v10 原版
    'b9c70cc3576b540d8295ad217197a9b012dc401211e8245bf92ec97665877232', // v9 原版
    'daa7307494bd85150c483d4bc205a3a1969e465b492ca2ed1db84361971ce225', // v8 原版
    '4cddc6d0bc6a41e728772cb14a2636dbaf3b85a1de7c7b44d80d14bc5afe9b98', // v7 原版
    '9ddd0114fbcbacb79ba9677ab30bf3ae545496e77792fb596dc7de982b318e0e', // v6 原版
    // v1 原版（v2 起明令数学定界符只用 `$…$` / `$$…$$`，2026-09-15）
    '1aa043399cde7c8140b0d24cfc6c29c8ed62574d685e2f6266e73730f4d0010c',
    // v2 原版（v3 起要求 `$$` 围栏独占一行，2026-09-16）
    '2d92737c7a6d9d583db1a852271de95734d3aee4fbc7d5d5f7fcc8547082627c',
    // v3 原版（v4 起由节 writer 在本节范围内留图位，2026-12-01）
    '5a0f3a68d464196326c435a8a592aae636ee34bb0968517d3452faf194875237',
    // v4 原版（v5 起图位加规格密度规则，2026-12-01）
    'eba6ee42ee1a1fc80b12ff7742a26e964d1db1fc62e53cc2fa984ceb5e2f8929',
    // v5 原版（v6 起规格写法规则：实物画法 + 数量、一种定位约定、只数一种标记；成熟文本记法不换图，2026-12-02）
    'd84f8881395a1898e7aca724dbafb8a50e47cd9e501e60915c86b3ad79e9fc3e',
  ],
  'ingest-enricher': [
    'b04f6faffde4c30adacbbfade4e6c2083747ab7e7d191c992bc9e1ec883adba3', // v21 原版
    '499e4c97b96cb5fbb7d20bd2ef7e6950fbf7adef8c8b9a679405f7f28105e233', // v20 原版
    '96187b49461ca172b2655a55e67c13bf1f7edbeac2cf8eff61db1c70d22710ca', // v19 原版
    'f91f2b30eb071990855bbc9495ab78aa87301359ff8badd3d501696645fa8765', // v18 原版
    '4dafca91b89fda7fa3681ee24343f4d2acd8e35955b921b5bfbd1d9fb92387e8', // v17 原版
    'd13244452c3a705784b980e9b96b8525b42b0187935a9d00c67bc3e48de3db10', // v16 原版
    '79d4bfc00ff1e7c3fb2017951ff1f4f1fe3c90d48b00bc25fbb2e78fa0464560', // v15 原版
    '4285ea81232e1bf7b2a1c98671f200e6c4cfa09d6a8876dda676bf56d327a318',
    'f44633a47747a8628768182ea951d064906477f54445ace2dfb5488cf903f396',
    // v6 原版（v7 起 quiz callout 用 `---` 携带答案）
    '80b59ca6cac1379537030d577a4802f25cbed8b050ff48bb6e1f3e60550c9a2d',
    // v7 原版（v8 起明确要求 `---` 前后留空 `>` 行、禁止自造 问：/答： 标签）
    '43c234261331d6d64b267e54cc19522e392f0723a599daa6d775a9f4e5fae7e7',
    // v8 原版（v9 起 callout/配图锚定 difficulties 标注难点，P1）
    '581e2fbbdf933dfc1e4c347ce89c768f88e6df45ca7a6d763c28e2e081679dee',
    // v9 原版（v10 起明令数学定界符只用 `$…$` / `$$…$$`，2026-09-15）
    '3baeed97ade3f4f5b63ac33aedcac83977e0d92a370974b42aed031f8da402f5',
    // v10 原版（v11 起明令 callout 的每一行都要 `> `，含空行/围栏/分隔符/答案，2026-09-15）
    '3960b0bc4d9097971b47cb0cb8ed5402b432cb1f9fdd507218ebc4bed6b5b47e',
    // v11 原版（v12 起要求 `$$` 围栏独占一行，2026-09-16）
    'fe5db8249ec600e5bbd55e9b4a63d441a6785b116392aef08d3efdd3c0c038fe',
    // v12 原版（v13 起生图工具改为图注 + 逐项规格并经核查，失败不插图，2026-12-01）
    'dc519c11b974b1265afb2837377a08cd382b9ab590d6a129da3021ea38053577',
    // v13 原版（v14 起生图规格同样遵守密度规则，2026-12-01）
    '6c8e70fc79638649e714940c01f9fb265a5acd966bc5be787942711e5417ce72',
    // v14 原版（v15 起生图规格同步精简版规格写法规则，2026-12-02）
    'c7810c6c615ec8eb972ef2ecde2ed74582ed85895e2ce3db3876d5e46b16a689',
  ],
  'reenrich-supplement': [
    '7b7f5962c9f159d6bd77c91e45c9e3f6994553aee239de3021a09ad05680fba7', // v5 原版
    // v1 原版（v2 起明令数学定界符只用 `$…$` / `$$…$$`，2026-09-15）
    '4989be77c717ab1f776cc2de28011764b174638e185558066185d4ac482d3c64',
    // v2 原版（v3 起要求 `$$` 围栏独占一行，2026-09-16）
    'c6f12a8cdaa0964d90616ce37cb06076f1af619e7a4aa1c94f5a86a388dcbb0d',
    // v3 原版（v4 起可把模拟空间结构的文字块换成图位 + 表格并新增图位，2026-12-01）
    'db5e1fcc1e4780acd7c7f17dd2ff160e0f7dbb380ff813784c47ca63d15f209e',
    // v4 原版（v5 起规格写法规则：实物画法 + 数量、一种定位约定、只数一种标记；成熟文本记法不换图，2026-12-02）
    'ac5844c0bd6de60dcb59e45d4b6ff31d764e04cb3caa8d7fbe8b91d1d1c8a676',
  ],
};

export const RETIRED_BUILTIN_SKILLS = ['ingest-indexer'] as const;

export type RetiredBuiltinSkillId = (typeof RETIRED_BUILTIN_SKILLS)[number];

/** 历史内置模板的完整文件 SHA-256；只允许自动删除精确匹配的原版。 */
export const RETIRED_BUILTIN_HASHES: Record<RetiredBuiltinSkillId, readonly string[]> = {
  'ingest-indexer': ['cef3712f6c94035131dfbe005b91b5d5913f6f63ae09889f24c80b5c77238a8c'],
};

const RETIRED_IDS = new Set<string>(RETIRED_BUILTIN_SKILLS);

export function isRetiredBuiltinSkill(id: string): id is RetiredBuiltinSkillId {
  return RETIRED_IDS.has(id);
}
