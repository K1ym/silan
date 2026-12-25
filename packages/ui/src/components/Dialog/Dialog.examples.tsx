import { useState } from "react";
import { Button } from "../Button/Button.tsx";
import { Icon } from "../Icon/Icon.tsx";
import { IconButton } from "../IconButton/IconButton.tsx";
import { Field } from "../Input/Field.tsx";
import { Input } from "../Input/Input.tsx";
import { Dialog } from "./Dialog.tsx";

export function RenameSpaceDialog() {
  const [open, setOpen] = useState(false);
  const [spaceName, setSpaceName] = useState("厨房装修与报价");

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        render={
          <Button variant="secondary" leading={<Icon name="pencil" size="sm" />}>
            重命名空间
          </Button>
        }
      />
      <Dialog.Portal>
        <Dialog.Content>
          <Dialog.Header>
            <div>
              <Dialog.Title>重命名空间</Dialog.Title>
              <Dialog.Description>
                只更改显示名称，不会影响已保存的动态笔记和目录权限范围。
              </Dialog.Description>
            </div>
            <Dialog.Close
              render={
                <IconButton aria-label="关闭对话框" size="sm">
                  <Icon name="x" size="xs" />
                </IconButton>
              }
            />
          </Dialog.Header>

          <Dialog.Body>
            <Field.Root>
              <Field.Label>空间名称</Field.Label>
              <Input value={spaceName} onValueChange={setSpaceName} clearable />
            </Field.Root>
          </Dialog.Body>

          <Dialog.Footer>
            <Dialog.Close render={<Button variant="secondary">取消</Button>} />
            <Button variant="primary" onClick={() => setOpen(false)}>
              保存名称
            </Button>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
