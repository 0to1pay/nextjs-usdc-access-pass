# 호스팅 USDC·USDT 결제로 Next.js 이용권 지급하기

[English](README.md)

기존 회원 로그인을 사용하는 Next.js 앱에 정액 결제 링크 또는 주문별 체크아웃을 연결합니다. 기본 테스트망은 Base Sepolia USDC입니다. 같은 앱에서 Ethereum USDC·USDT, Base 네이티브 USDC, TRON USDT 실결제를 처리할 수 있습니다.

### 가맹점 워커 준비

1. Node.js 22.20 이상과 PostgreSQL을 준비합니다. 기존 PostgreSQL 서버에 이 워커 전용 DB나 스키마를 만드세요. 결제 프로필별 스키마를 사용하고 루트 데모에도 별도 스키마를 지정합니다.
2. [테스트 대시보드](https://0to1pay.com/merchant?lang=ko#payment-links)에서 Base Sepolia 상품 수취 주소와 `fulfillment.requested`를 받을 전용 HTTPS 웹훅을 준비합니다. 같은 웹훅을 선택해 고정 가격 링크를 발급하세요. 구매 버튼 연결과 지갑 복구는 [결제 링크 가이드](https://0to1pay.com/guides/hosted-payment-links?lang=ko)에 있습니다.
3. 이 폴더에서 `npm ci`와 `cp .env.example .env`를 실행합니다. DB 주소, 가맹점 ID·프로젝트 ID와 `fulfillment:execute`, `fulfillment:results` 권한의 프로젝트 테스트 API 키를 입력하세요. 웹훅의 서명 키 ID와 base64url 서명 비밀은 각각 `WEBHOOK_KEY_ID`, `WEBHOOK_SECRET`에 넣습니다. `HOSTED_LINK_ID`에는 발급된 링크의 UUID를, `HOSTED_PRODUCT_REF`에는 대시보드의 상품 코드를 그대로 입력하세요. 이 값들은 서버 환경에 보관합니다.
4. 운영자가 해당 네트워크의 실결제를 활성화하고 프로젝트의 유료 구독이 유효하면 실결제 대시보드에서 별도의 상품 링크와 웹훅, `sp_live_` 프로젝트 키를 만듭니다. 해당 값을 `LIVE_*`에 입력하고 `LIVE_DATABASE_URL`에는 실결제 스키마를 지정합니다. `MERCHANT_ID`와 `PROJECT_ID`는 두 환경에서 동일하게 사용합니다.
5. `npm run migrate` 후 `npm run worker`를 실행합니다. 한 워커 프로세스가 구성된 양쪽 환경의 지급과 결과 보고를 처리합니다. 각 구매 버튼에는 해당 환경의 공개 구매 URL을 넣으세요.

### Next.js에서 연결

이 폴더를 기존 서버 프로젝트에 추가하고 의존성을 설치하거나 하위 패키지 그대로 사용하세요. 아래 `my-app/auth`의 두 함수는 가맹점의 기존 로그인·검증된 지갑 저장소에 연결할 부분입니다.

```js
// lib/hosted-pass.js
import 'server-only';
import { configureHostedPass, connectDatabase } from '../examples/hosted-access-pass/service.mjs';
import { currentMember, verifiedWalletForMember } from './my-app/auth';

export const hostedPass = configureHostedPass(connectDatabase(), async request => {
  const member = await currentMember(request);
  if (!member) return null;
  return verifiedWalletForMember(member.id); // {network_id: 'eip155:84532', address} 또는 null
});
```

```js
// app/api/webhooks/0to1pay/route.js — 이 HTTPS 주소를 전용 웹훅에 등록
import { hostedPass } from '@/lib/hosted-pass';
export const runtime = 'nodejs';
export const POST = hostedPass.webhook;
```

```js
// app/api/member-download/route.js — 보호할 파일을 내주는 경로에서 권한 확인
import { hostedPass } from '@/lib/hosted-pass';
import { openMemberDownload } from '@/lib/my-app/content';
export const runtime = 'nodejs';
export async function GET(request) {
  const access = await hostedPass.access(request);
  if (!access.ok) return access;
  return openMemberDownload(); // 보호할 파일을 private, no-store 캐시 정책으로 반환
}
```

가맹점은 현재 회원의 로그인과 지갑 소유권을 확인한 뒤 그 계정의 지갑을 반환해야 합니다. 예를 들어 로그인한 회원에게 가맹점 도메인·세션·네트워크·지갑·만료 시각을 담은 일회성 메시지에 서명하게 하고 서버에서 한 번만 소비하세요. 같은 지갑을 다른 계정에 중복 연결하지 않도록 저장합니다. 이 예제는 이 연결 정보를 가맹점 함수로 읽으며, 자체 로그인이나 라이선스 키를 발급하지 않습니다. 결제가 회원 연결보다 먼저 도착해도 원 지갑 소유를 확인하면 기존 이용권으로 접근할 수 있습니다. 인증된 지갑이 없으면 401, 다른 지갑이거나 활성 이용권이 없으면 403, 허가된 구매자는 200입니다. URL의 회원 ID·지갑 주소·주문 번호·거래 해시는 접근 권한이 될 수 없습니다.

실결제 웹훅은 `configureHostedPass(connectDatabase('live'), verifiedWallet, 'live')`로 만든 핸들러에 연결합니다. 실결제 상품은 해당 프로필의 접근 검사로 보호하고, 지갑 확인 함수는 실제 결제 지갑의 네트워크 ID와 주소를 반환합니다. TRON Base58Check 주소는 대소문자를 그대로 보존하세요.

### 결제 네트워크 설정

| 실결제 네트워크 | 네트워크 ID | 자산 |
| --- | --- | --- |
| Ethereum | `eip155:1` | `stable:USDC` 또는 `stable:USDT` |
| Base | `eip155:8453` | 네이티브 `stable:USDC` |
| TRON | `tron:728126428` | `stable:USDT` |

한 가지 실결제 수단을 쓸 때는 `LIVE_NETWORK_ID`와 `LIVE_ASSET`을 설정합니다. 두 값을 비워 두면 기존 Base USDC 설정이 적용됩니다. Ethereum에서는 자산을 명시해야 합니다. 네 결제 수단 모두 소수점 6자리를 사용하므로 2.50 토큰은 `2500000`입니다. 테스트 설정인 `NETWORK_ID`와 `ASSET`으로 Base Sepolia, Ethereum Sepolia USDC 또는 TRON Nile USDT를 선택할 수 있습니다.

여러 결제 링크로 같은 이용권을 판매하려면 대시보드에서 네트워크·자산별 링크를 같은 상품 코드와 전용 이행 웹훅에 연결한 뒤, 발급된 링크 ID로 `.env.example`의 `LIVE_HOSTED_LINKS_JSON` 배열을 채우세요. 워커 하나가 모든 링크를 처리합니다. 구매자에게 새 견적을 발급할 때마다 가맹점의 수취 주소가 하나씩 할당됩니다. 만료된 견적의 주소도 할당된 상태로 남으므로 잔여 수량을 확인하고 가맹점 API로 보충하세요.

### 주문별 호스팅 체크아웃

Ethereum USDT를 판매하는 서버 경로에서는 `configureOrderPass(connectDatabase('live'), 'live', {networkId:'eip155:1', asset:'stable:USDT'})`를 호출합니다. 다른 결제 수단도 위 표의 값으로 같은 프로세스에 구성할 수 있습니다. 서버에서 주문의 결제 수단을 확정한 뒤 체크아웃을 시작하세요.

`configureOrderPass(connectDatabase(), 'test')` 또는 `configureOrderPass(connectDatabase('live'), 'live')`로 주문용 프로필을 만듭니다. 가맹점 서버의 경로에서 환경을 지정하고, 테스트의 `ORDER_*`와 실결제의 `LIVE_ORDER_*`에 제목, 토큰의 6자리 소수 단위 금액, 전용 `payment.decision_changed` 웹훅의 서명 키를 설정합니다. 주문 발급에는 `payments:write`, 결제 확인에는 `payments:read` 권한을 사용합니다.

가맹점의 로그인과 장바구니 소유를 확인한 뒤 `start({memberId, reference, locale})`를 호출해 반환된 `checkout_url`을 구매자에게 전달합니다. 구매자는 0to1pay 체크아웃에서 확정된 금액과 자산을 확인하고 자기 지갑에서 승인합니다. 전용 경로에는 프로필의 `webhook`을 연결합니다. 보호 경로의 `access({memberId, reference})`가 `active: true`를 반환하면 해당 회원에게 상품을 제공합니다. 서버는 환경과 프로젝트가 일치하는 결제를 확인하고, 확정 영수증의 네트워크·토큰 계약·소수 자릿수·수취 금액을 저장된 주문과 대조한 뒤 한 번만 지급 시각을 기록합니다. [Next.js 주문 라우트 코드](README.md#create-a-hosted-session-for-an-individual-order)

### 지급과 재전달

웹훅은 원본 본문의 서명을 검증하고 프로젝트와 환경, 해당 링크와 상품, 결제 지갑 네트워크을 확인합니다. HTTP 200은 SDK 수신함 저장을 뜻합니다. 워커는 실행 권한을 받은 뒤 이용권과 전송할 결과를 같은 DB 트랜잭션에 기록합니다. 재전달되거나 커밋 직후 워커를 재시작해도 주문별 지급은 한 건입니다. 예제 이용권에는 자동 만료일이 없습니다. 상품 만료·환불은 가맹점 정책입니다. 현재 호스팅 링크는 결제의 지급 자격이 사라지면 가맹점 검토 대상으로 남깁니다. 테스트의 명시적 버전별 회수·복구 명령은 자동 환불을 뜻하지 않습니다.

### 로컬 검증

테스트용 PostgreSQL에서 임시 스키마 생성·삭제 권한을 가진 계정을 사용합니다. 이 폴더에서 `npm ci` 후 `DATABASE_URL=postgresql://… npm test`를 실행하세요. 실제 SDK 서명·로컬 HTTP·PostgreSQL로 검증하고, 플랫폼의 실행 승인·결과 응답·결제 조회와 가맹점 지갑 세션은 테스트용으로 제공합니다. 같은 주문 번호로 테스트와 실결제를 처리하며 지급과 재전달을 확인합니다. 자금이나 지갑 연결은 필요 없습니다. [별도로 확인한 공개 테스트넷 구매 기록](../../docs/hosted-payment-link-receipt.md)
