import type { firstChatEnglish } from "../en-US/brickFirstChat";

export const firstChatKorean: typeof firstChatEnglish = {
    computer: "저는 제 컴퓨터가 있어서 자리를 비운 동안에도 일할 수 있어요",
    apps: "허락해 주시면 이메일, 캘린더 같은 앱을 사용할게요",
    ask: "저를 뭐라고 부르고 싶으세요?",
    later: "나중에 바꿀 수 있어요.",
    names: ["이슬", "달빛", "햇살"],
    type: "이름 입력",
    save: "저장",
    cancel: "취소",
    saved: (name) => `이제 제 이름은 ${name}이에요.`,
    failed: "이름을 저장하지 못했어요. 다시 시도해 주세요.",
    email: "받은편지함을 읽고 답장 초안을 작성해요",
    calendar: "일정을 확인하고 회의를 계획해요",
    other: "이 앱을 연결하면 함께 사용할 수 있어요",
    connect: "연결",
    allow: "사용 허용",
    more: "앱 더 보기",
    stopped: "로그인이 중단되었어요. 준비되면 다시 시도해 주세요.",
    unchecked: "성공했는지 확인하지 못했어요. 다시 시도해 주세요.",
    blocked: "로그인 창이 열리지 않았어요. 팝업을 허용하고 다시 시도해 주세요.",
    notLet: "연결은 되었지만 접근 권한을 받지 못했어요. 다시 시도해 주세요.",
};
