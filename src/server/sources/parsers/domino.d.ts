// 当前包的内置声明仍指向未加作用域的旧名称 domino。
declare module '@mixmark-io/domino' {
  export function createDocument(html: string): Document;
  export const impl: { HTMLUnknownElement: typeof HTMLUnknownElement };
}
