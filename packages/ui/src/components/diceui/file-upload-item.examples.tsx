import { FileUpload, FileUploadList } from "./file-upload-core.tsx";
import { FileUploadClear } from "./file-upload-item.tsx";
export function DefaultFileUploadItems() {
  return (
    <FileUpload>
      <FileUploadList />
      <FileUploadClear>清空</FileUploadClear>
    </FileUpload>
  );
}
