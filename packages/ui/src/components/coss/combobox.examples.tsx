import { Combobox, ComboboxInput, ComboboxItem, ComboboxList, ComboboxPopup } from "./combobox.tsx";
export function DefaultCombobox() {
  return (
    <Combobox items={["日常笔记", "周报草稿", "项目资料"]}>
      <ComboboxInput placeholder="选择空间…" />
      <ComboboxPopup>
        <ComboboxList>
          {(item: string) => <ComboboxItem key={item} value={item}>{item}</ComboboxItem>}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
