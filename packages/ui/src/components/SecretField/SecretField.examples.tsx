import { CopyField, SecretField } from "./SecretField.tsx";

export function DefaultSecretField() {
  return (
    <div className="flex max-w-md flex-col gap-3">
      <SecretField defaultValue="sk-silan-vault-9f2a8c4e" readOnly />
      <CopyField value="PAIR-8492-K7M4" />
    </div>
  );
}
