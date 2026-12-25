import { AlertDialog as BaseAlertDialog } from "@base-ui/react/alert-dialog";
import { Button as BaseButton } from "@base-ui/react/button";
import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { CheckboxGroup as BaseCheckboxGroup } from "@base-ui/react/checkbox-group";
import { ContextMenu as BaseContextMenu } from "@base-ui/react/context-menu";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { Drawer as BaseDrawer } from "@base-ui/react/drawer";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { Radio as BaseRadio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import { Select as BaseSelect } from "@base-ui/react/select";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ComponentProps } from "react";

export function ButtonPrimitive(props: ComponentProps<typeof BaseButton>) {
  return <BaseButton {...props} />;
}

export const DialogPrimitive = {
  Root: (props: ComponentProps<typeof BaseDialog.Root>) => <BaseDialog.Root {...props} />,
  Trigger: (props: ComponentProps<typeof BaseDialog.Trigger>) => <BaseDialog.Trigger {...props} />,
  Portal: (props: ComponentProps<typeof BaseDialog.Portal>) => <BaseDialog.Portal {...props} />,
  Backdrop: (props: ComponentProps<typeof BaseDialog.Backdrop>) => <BaseDialog.Backdrop {...props} />,
  Viewport: (props: ComponentProps<typeof BaseDialog.Viewport>) => <BaseDialog.Viewport {...props} />,
  Popup: (props: ComponentProps<typeof BaseDialog.Popup>) => <BaseDialog.Popup {...props} />,
  Title: (props: ComponentProps<typeof BaseDialog.Title>) => <BaseDialog.Title {...props} />,
  Description: (props: ComponentProps<typeof BaseDialog.Description>) => <BaseDialog.Description {...props} />,
  Close: (props: ComponentProps<typeof BaseDialog.Close>) => <BaseDialog.Close {...props} />,
};

export const AlertDialogPrimitive = {
  Root: (props: ComponentProps<typeof BaseAlertDialog.Root>) => <BaseAlertDialog.Root {...props} />,
  Trigger: (props: ComponentProps<typeof BaseAlertDialog.Trigger>) => <BaseAlertDialog.Trigger {...props} />,
  Portal: (props: ComponentProps<typeof BaseAlertDialog.Portal>) => <BaseAlertDialog.Portal {...props} />,
  Backdrop: (props: ComponentProps<typeof BaseAlertDialog.Backdrop>) => <BaseAlertDialog.Backdrop {...props} />,
  Viewport: (props: ComponentProps<typeof BaseAlertDialog.Viewport>) => <BaseAlertDialog.Viewport {...props} />,
  Popup: (props: ComponentProps<typeof BaseAlertDialog.Popup>) => <BaseAlertDialog.Popup {...props} />,
  Title: (props: ComponentProps<typeof BaseAlertDialog.Title>) => <BaseAlertDialog.Title {...props} />,
  Description: (props: ComponentProps<typeof BaseAlertDialog.Description>) => <BaseAlertDialog.Description {...props} />,
  Close: (props: ComponentProps<typeof BaseAlertDialog.Close>) => <BaseAlertDialog.Close {...props} />,
};

export const PopoverPrimitive = {
  Root: (props: ComponentProps<typeof BasePopover.Root>) => <BasePopover.Root {...props} />,
  Trigger: (props: ComponentProps<typeof BasePopover.Trigger>) => <BasePopover.Trigger {...props} />,
  Portal: (props: ComponentProps<typeof BasePopover.Portal>) => <BasePopover.Portal {...props} />,
  Backdrop: (props: ComponentProps<typeof BasePopover.Backdrop>) => <BasePopover.Backdrop {...props} />,
  Positioner: (props: ComponentProps<typeof BasePopover.Positioner>) => <BasePopover.Positioner {...props} />,
  Popup: (props: ComponentProps<typeof BasePopover.Popup>) => <BasePopover.Popup {...props} />,
  Title: (props: ComponentProps<typeof BasePopover.Title>) => <BasePopover.Title {...props} />,
  Description: (props: ComponentProps<typeof BasePopover.Description>) => <BasePopover.Description {...props} />,
  Close: (props: ComponentProps<typeof BasePopover.Close>) => <BasePopover.Close {...props} />,
};

export const MenuPrimitive = {
  Root: (props: ComponentProps<typeof BaseMenu.Root>) => <BaseMenu.Root {...props} />,
  Trigger: (props: ComponentProps<typeof BaseMenu.Trigger>) => <BaseMenu.Trigger {...props} />,
  Portal: (props: ComponentProps<typeof BaseMenu.Portal>) => <BaseMenu.Portal {...props} />,
  Backdrop: (props: ComponentProps<typeof BaseMenu.Backdrop>) => <BaseMenu.Backdrop {...props} />,
  Positioner: (props: ComponentProps<typeof BaseMenu.Positioner>) => <BaseMenu.Positioner {...props} />,
  Popup: (props: ComponentProps<typeof BaseMenu.Popup>) => <BaseMenu.Popup {...props} />,
  Group: (props: ComponentProps<typeof BaseMenu.Group>) => <BaseMenu.Group {...props} />,
  GroupLabel: (props: ComponentProps<typeof BaseMenu.GroupLabel>) => <BaseMenu.GroupLabel {...props} />,
  Item: (props: ComponentProps<typeof BaseMenu.Item>) => <BaseMenu.Item {...props} />,
  CheckboxItem: (props: ComponentProps<typeof BaseMenu.CheckboxItem>) => <BaseMenu.CheckboxItem {...props} />,
  CheckboxItemIndicator: (props: ComponentProps<typeof BaseMenu.CheckboxItemIndicator>) => (
    <BaseMenu.CheckboxItemIndicator {...props} />
  ),
  RadioGroup: (props: ComponentProps<typeof BaseMenu.RadioGroup>) => <BaseMenu.RadioGroup {...props} />,
  RadioItem: (props: ComponentProps<typeof BaseMenu.RadioItem>) => <BaseMenu.RadioItem {...props} />,
  RadioItemIndicator: (props: ComponentProps<typeof BaseMenu.RadioItemIndicator>) => (
    <BaseMenu.RadioItemIndicator {...props} />
  ),
  Separator: (props: ComponentProps<typeof BaseMenu.Separator>) => <BaseMenu.Separator {...props} />,
  SubmenuRoot: (props: ComponentProps<typeof BaseMenu.SubmenuRoot>) => <BaseMenu.SubmenuRoot {...props} />,
  SubmenuTrigger: (props: ComponentProps<typeof BaseMenu.SubmenuTrigger>) => <BaseMenu.SubmenuTrigger {...props} />,
};

export const ContextMenuPrimitive = {
  Root: (props: ComponentProps<typeof BaseContextMenu.Root>) => <BaseContextMenu.Root {...props} />,
  Trigger: (props: ComponentProps<typeof BaseContextMenu.Trigger>) => <BaseContextMenu.Trigger {...props} />,
  Portal: (props: ComponentProps<typeof BaseContextMenu.Portal>) => <BaseContextMenu.Portal {...props} />,
  Backdrop: (props: ComponentProps<typeof BaseContextMenu.Backdrop>) => <BaseContextMenu.Backdrop {...props} />,
  Positioner: (props: ComponentProps<typeof BaseContextMenu.Positioner>) => <BaseContextMenu.Positioner {...props} />,
  Popup: (props: ComponentProps<typeof BaseContextMenu.Popup>) => <BaseContextMenu.Popup {...props} />,
  Group: (props: ComponentProps<typeof BaseContextMenu.Group>) => <BaseContextMenu.Group {...props} />,
  GroupLabel: (props: ComponentProps<typeof BaseContextMenu.GroupLabel>) => <BaseContextMenu.GroupLabel {...props} />,
  Item: (props: ComponentProps<typeof BaseContextMenu.Item>) => <BaseContextMenu.Item {...props} />,
  CheckboxItem: (props: ComponentProps<typeof BaseContextMenu.CheckboxItem>) => (
    <BaseContextMenu.CheckboxItem {...props} />
  ),
  CheckboxItemIndicator: (props: ComponentProps<typeof BaseContextMenu.CheckboxItemIndicator>) => (
    <BaseContextMenu.CheckboxItemIndicator {...props} />
  ),
  RadioGroup: (props: ComponentProps<typeof BaseContextMenu.RadioGroup>) => <BaseContextMenu.RadioGroup {...props} />,
  RadioItem: (props: ComponentProps<typeof BaseContextMenu.RadioItem>) => <BaseContextMenu.RadioItem {...props} />,
  RadioItemIndicator: (props: ComponentProps<typeof BaseContextMenu.RadioItemIndicator>) => (
    <BaseContextMenu.RadioItemIndicator {...props} />
  ),
  Separator: (props: ComponentProps<typeof BaseContextMenu.Separator>) => <BaseContextMenu.Separator {...props} />,
  SubmenuRoot: (props: ComponentProps<typeof BaseContextMenu.SubmenuRoot>) => <BaseContextMenu.SubmenuRoot {...props} />,
  SubmenuTrigger: (props: ComponentProps<typeof BaseContextMenu.SubmenuTrigger>) => (
    <BaseContextMenu.SubmenuTrigger {...props} />
  ),
};

export const SelectPrimitive = {
  Root: <Value, Multiple extends boolean | undefined = false>(
    props: ComponentProps<typeof BaseSelect.Root<Value, Multiple>>,
  ) => <BaseSelect.Root {...props} />,
  Trigger: (props: ComponentProps<typeof BaseSelect.Trigger>) => <BaseSelect.Trigger {...props} />,
  Value: (props: ComponentProps<typeof BaseSelect.Value>) => <BaseSelect.Value {...props} />,
  Icon: (props: ComponentProps<typeof BaseSelect.Icon>) => <BaseSelect.Icon {...props} />,
  Portal: (props: ComponentProps<typeof BaseSelect.Portal>) => <BaseSelect.Portal {...props} />,
  Backdrop: (props: ComponentProps<typeof BaseSelect.Backdrop>) => <BaseSelect.Backdrop {...props} />,
  Positioner: (props: ComponentProps<typeof BaseSelect.Positioner>) => <BaseSelect.Positioner {...props} />,
  Popup: (props: ComponentProps<typeof BaseSelect.Popup>) => <BaseSelect.Popup {...props} />,
  List: (props: ComponentProps<typeof BaseSelect.List>) => <BaseSelect.List {...props} />,
  Group: (props: ComponentProps<typeof BaseSelect.Group>) => <BaseSelect.Group {...props} />,
  GroupLabel: (props: ComponentProps<typeof BaseSelect.GroupLabel>) => <BaseSelect.GroupLabel {...props} />,
  Item: (props: ComponentProps<typeof BaseSelect.Item>) => <BaseSelect.Item {...props} />,
  ItemIndicator: (props: ComponentProps<typeof BaseSelect.ItemIndicator>) => <BaseSelect.ItemIndicator {...props} />,
  ItemText: (props: ComponentProps<typeof BaseSelect.ItemText>) => <BaseSelect.ItemText {...props} />,
  Separator: (props: ComponentProps<typeof BaseSelect.Separator>) => <BaseSelect.Separator {...props} />,
};

export const TabsPrimitive = {
  Root: (props: ComponentProps<typeof BaseTabs.Root>) => <BaseTabs.Root {...props} />,
  List: (props: ComponentProps<typeof BaseTabs.List>) => <BaseTabs.List {...props} />,
  Tab: (props: ComponentProps<typeof BaseTabs.Tab>) => <BaseTabs.Tab {...props} />,
  Indicator: (props: ComponentProps<typeof BaseTabs.Indicator>) => <BaseTabs.Indicator {...props} />,
  Panel: (props: ComponentProps<typeof BaseTabs.Panel>) => <BaseTabs.Panel {...props} />,
};

export const SwitchPrimitive = {
  Root: (props: ComponentProps<typeof BaseSwitch.Root>) => <BaseSwitch.Root {...props} />,
  Thumb: (props: ComponentProps<typeof BaseSwitch.Thumb>) => <BaseSwitch.Thumb {...props} />,
};

export const CheckboxPrimitive = {
  Root: (props: ComponentProps<typeof BaseCheckbox.Root>) => <BaseCheckbox.Root {...props} />,
  Indicator: (props: ComponentProps<typeof BaseCheckbox.Indicator>) => <BaseCheckbox.Indicator {...props} />,
  Group: (props: ComponentProps<typeof BaseCheckboxGroup>) => <BaseCheckboxGroup {...props} />,
};

export const TooltipPrimitive = {
  Provider: (props: ComponentProps<typeof BaseTooltip.Provider>) => <BaseTooltip.Provider {...props} />,
  Root: (props: ComponentProps<typeof BaseTooltip.Root>) => <BaseTooltip.Root {...props} />,
  Trigger: (props: ComponentProps<typeof BaseTooltip.Trigger>) => <BaseTooltip.Trigger {...props} />,
  Portal: (props: ComponentProps<typeof BaseTooltip.Portal>) => <BaseTooltip.Portal {...props} />,
  Positioner: (props: ComponentProps<typeof BaseTooltip.Positioner>) => <BaseTooltip.Positioner {...props} />,
  Popup: (props: ComponentProps<typeof BaseTooltip.Popup>) => <BaseTooltip.Popup {...props} />,
};

export const DrawerPrimitive = {
  Root: (props: ComponentProps<typeof BaseDrawer.Root>) => <BaseDrawer.Root {...props} />,
  Trigger: (props: ComponentProps<typeof BaseDrawer.Trigger>) => <BaseDrawer.Trigger {...props} />,
  Portal: (props: ComponentProps<typeof BaseDrawer.Portal>) => <BaseDrawer.Portal {...props} />,
  Backdrop: (props: ComponentProps<typeof BaseDrawer.Backdrop>) => <BaseDrawer.Backdrop {...props} />,
  Viewport: (props: ComponentProps<typeof BaseDrawer.Viewport>) => <BaseDrawer.Viewport {...props} />,
  Popup: (props: ComponentProps<typeof BaseDrawer.Popup>) => <BaseDrawer.Popup {...props} />,
  Content: (props: ComponentProps<typeof BaseDrawer.Content>) => <BaseDrawer.Content {...props} />,
  Title: (props: ComponentProps<typeof BaseDrawer.Title>) => <BaseDrawer.Title {...props} />,
  Description: (props: ComponentProps<typeof BaseDrawer.Description>) => <BaseDrawer.Description {...props} />,
  Close: (props: ComponentProps<typeof BaseDrawer.Close>) => <BaseDrawer.Close {...props} />,
};

export const RadioPrimitive = {
  Group: (props: ComponentProps<typeof BaseRadioGroup>) => <BaseRadioGroup {...props} />,
  Item: (props: ComponentProps<typeof BaseRadio.Root>) => <BaseRadio.Root {...props} />,
  Indicator: (props: ComponentProps<typeof BaseRadio.Indicator>) => <BaseRadio.Indicator {...props} />,
};
