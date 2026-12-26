// Node 가 TS 파일을 바로 돌릴 때 확장자 없는 상대 import 를 .ts 로 찾아 준다(pnpm db:seed 전용).
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".")) throw error;
      return next(`${specifier}.ts`, context);
    }
  },
});
