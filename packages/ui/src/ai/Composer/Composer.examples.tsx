import { Composer, ComposerActions, ComposerInput, ComposerSubmit } from "./Composer.tsx";
export function DefaultComposer() {
  return (
    <Composer>
      <ComposerInput placeholder="告诉 Silan 接下来做什么…" />
      <ComposerActions>
        <ComposerSubmit />
      </ComposerActions>
    </Composer>
  );
}
