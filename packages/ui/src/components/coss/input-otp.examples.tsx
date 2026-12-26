import { InputOTP, InputOTPGroup, InputOTPSlot } from "./input-otp.tsx";
export function DefaultInputOTP() {
  return (
    <InputOTP maxLength={6} defaultValue="248610">
      <InputOTPGroup>
        <InputOTPSlot index={0} /><InputOTPSlot index={1} /><InputOTPSlot index={2} />
        <InputOTPSlot index={3} /><InputOTPSlot index={4} /><InputOTPSlot index={5} />
      </InputOTPGroup>
    </InputOTP>
  );
}
