# CAT — AI SNS 콘텐츠 자동화

원하는 콘텐츠와 일정을 한 번 정해두면, CAT가 정해진 시간마다 **소재를 찾고(리서치) → 콘텐츠를 만들고(제작) → 예약 발행하거나 메일로 보냅니다(전달)**.

## 기능

- **콘텐츠 자동화 만들기**
  - 요청: 목적, 타깃, 말투를 자연어로 적습니다.
  - 소재 출처: AI 창작 / 웹 검색(키워드) / 사이트(URL) / 내 에셋(저장한 자료를 회차마다 순서대로 사용)
  - 형식: 카드뉴스(3~10장) / 텍스트 글 / 이미지(이미지 프롬프트+캡션) / 영상(숏폼 스토리보드·대본)
  - 일정: 요일과 시간을 고릅니다(한국 시간). 기본 시간은 10시·12시·18시·21시이고 직접 추가할 수도 있습니다.
  - 전달: 예약함에 넣기(2시간 뒤 자동 발행, 그 전에 수정·취소 가능) / 자동 발행 / 메일로 받기
- **샘플 먼저 확인**: 현재 설정으로 실제 결과물을 만들어 본 뒤에만 자동화를 켤 수 있습니다. 샘플은 발행되지 않습니다. 콘텐츠 설정(요청·소재·형식)을 바꾸면 새 샘플을 다시 확인해야 합니다.
- **운영**: 켜기/일시중지, 지금 만들기, 다음 생성까지 남은 시간, 최근 실행 결과, 활동 기록(리서치·제작·전달 단계별 결과)
- **크레딧·한도**: 회차당 비용과 월 예상 비용을 보여줍니다. 활성 자동화는 최대 3개까지 켤 수 있습니다. 크레딧이 부족한 회차는 건너뛰고, 연속 3회 실패하면 자동으로 일시중지합니다. 워크스페이스의 첫 샘플은 무료입니다.
- **실제 발행**: Instagram·Threads·WordPress 자동 발행, 네이버 블로그 수동 발행 도우미 (아래 '실제 발행 연동')
- **예약함 / 결과 보관함 / 메일함 / 설정**: 발행 채널 연결, 내 에셋, 크레딧 충전(데모)을 관리합니다.

## 실행

```bash
npm install
npm start          # http://localhost:3000
npm test
```

| 환경 변수 | 설명 |
|---|---|
| `ANTHROPIC_API_KEY` | 설정하면 Claude가 웹 검색과 실제 콘텐츠 작성을 맡습니다. 없으면 **데모 모드**(템플릿 생성기)로 동작합니다. |
| `CAT_MODEL` | 사용할 Claude 모델 (기본 `claude-opus-5-5`) |
| `CAT_DEMO=1` | API 키가 있어도 데모 모드로 실행합니다. |
| `CAT_ADMIN_PASSWORD` | 관리자 로그인 비밀번호. **운영(`NODE_ENV=production`)에서 비어 있으면 관리 화면이 잠깁니다.** 로컬 개발에서는 비워 두면 로그인 없이 열립니다. |
| `PORT` | 서버 포트 (기본 3000) |
| `DATA_DIR` | 데이터 저장 폴더 (기본 `./data`, JSON 파일 하나) |

## 배포 (Render + GitHub)

저장소의 `render.yaml`(Blueprint)과 `Dockerfile`로 Render에 배포합니다. GitHub에 푸시하면 자동으로 다시 배포됩니다.

1. [Render](https://render.com/)에 GitHub 계정으로 가입하고, Render GitHub 앱이 이 저장소에 접근하도록 허용합니다.
2. Render 대시보드 › **New** › **Blueprint** › 이 저장소와 배포할 브랜치를 고릅니다.
3. 입력란이 나오면 값을 넣습니다. 비워 두고 나중에 넣어도 됩니다.
   - `ANTHROPIC_API_KEY`: 비우면 데모 모드로 동작합니다.
   - `INSTAGRAM_APP_ID` / `_SECRET`, `THREADS_APP_ID` / `_SECRET`
   - `CAT_ADMIN_PASSWORD`: 관리 화면 로그인 비밀번호입니다. 길고 추측하기 어렵게 정하세요.
   - `CAT_SECRET_KEY`: 자동으로 만들어집니다.
4. 배포가 끝나면 `https://<서비스이름>.onrender.com` 주소가 생깁니다. 이 주소는 `PUBLIC_BASE_URL`로 자동 인식됩니다.
5. Meta 앱 대시보드에 OAuth 리디렉트 URI를 등록합니다: `https://<주소>/oauth/instagram/callback`, `https://<주소>/oauth/threads/callback`

참고

- 예약 실행이 멈추지 않고, 디스크(`/data`: DB와 카드 이미지)가 유지되도록 **유료 Starter 인스턴스**로 설정돼 있습니다. 무료 인스턴스는 쉬는 동안 스케줄러가 멈추고 디스크를 붙일 수 없습니다.
- 관리 화면과 API는 관리자 비밀번호로 로그인해야 열립니다. 세션은 30일 유지되고, 같은 IP에서 15분에 10번 틀리면 잠시 막힙니다. 로그인 없이 열리는 경로는 Meta가 이미지를 가져가는 `/media/…`와 상태 확인 `/healthz`뿐입니다.
- 상태 확인 경로는 `/healthz`입니다.

## 구조

```
src/server.js     HTTP 서버 (JSON API + 정적 파일, 외부 프레임워크 없음) + 30초 주기 스케줄러
src/engine.js     규칙: 검증, 비용, 샘플→활성화, 실행 파이프라인, 전달, 스케줄러 tick
src/generator.js  리서치(웹 검색·사이트 읽기·에셋)와 제작(Claude 구조화 출력 / 데모)
src/schedule.js   KST 기준 다음 실행 시각 계산
src/publishers.js Instagram·Threads·WordPress 발행기, 네이버 블로그 본문 준비
src/oauth.js      Instagram·Threads OAuth, 장기 토큰 교환·갱신
src/channel.js    계정 모드별 발행(실제/수동/모의), 이미지 공개 URL, 토큰 자동 갱신
src/media.js      카드 이미지 렌더링 (SVG → JPEG, sharp)
src/secrets.js    토큰 암호화 (AES-256-GCM)
src/auth.js       관리자 비밀번호 로그인, 서명 쿠키 세션, 로그인 시도 제한
src/store.js      JSON 파일 저장소
public/           화면 (빌드 없는 바닐라 JS)
test/             node:test 테스트
```

## 실제 발행 연동

| 채널 | 방식 | 지원 형식 |
|---|---|---|
| Instagram | Instagram API with Instagram Login (Graph `v27.0`), 비즈니스/크리에이터 계정 | 카드뉴스(캐러셀 최대 20장), 이미지, 텍스트(표지 카드 이미지 + 캡션) |
| Threads | Threads API (`graph.threads.com/v1.0`) | 텍스트(500자), 이미지, 카드뉴스(캐러셀) |
| WordPress | REST API `POST /wp-json/wp/v2/posts` + 애플리케이션 비밀번호 | 모든 형식 (카드 이미지 포함 HTML 본문) |
| 네이버 블로그 | **공개 글쓰기 API 없음** → 수동 발행 도우미 | 서식 있는 본문을 복사하고 글쓰기 화면을 바로 엽니다 |

- 티스토리 Open API는 2024년 2월에 종료돼서 지원하지 않습니다.
- 카드뉴스·이미지는 서버가 1080×1350 JPEG로 렌더링해 `/media/...` 주소로 공개합니다. Instagram·Threads는 이 주소에서 이미지를 가져가므로 **https 공개 주소**가 필요합니다.
- 채널마다 발행 결과(링크·오류)를 기록합니다. 일부 채널만 실패하면 "일부 실패"로 표시하고, 실패한 채널만 다시 발행할 수 있습니다.
- Instagram·Threads 장기 토큰(60일)은 만료 20일 전부터 자동으로 갱신합니다. 토큰이 무효가 되면 계정에 "다시 연결" 표시가 뜹니다.
- 영상 형식은 아직 Instagram·Threads에 올릴 수 없습니다. 실제 영상 파일 생성이 먼저 필요합니다.

### 서버 설정

| 환경 변수 | 설명 |
|---|---|
| `PUBLIC_BASE_URL` | 이 사이트의 https 공개 주소 (예: `https://cat.example.com`). OAuth 리디렉트와 이미지 주소에 씁니다. |
| `CAT_SECRET_KEY` | 계정 토큰·비밀번호 암호화 키 (16자 이상 무작위 문자열). 바꾸면 저장된 연결을 다시 해야 합니다. |
| `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` | Meta 앱 대시보드 › Instagram › API setup with Instagram login 의 Instagram 앱 ID·시크릿 |
| `THREADS_APP_ID`, `THREADS_APP_SECRET` | Meta 앱 대시보드 › App settings › Basic 의 Threads 앱 ID·시크릿 |
| `IG_API_VERSION`, `THREADS_API_VERSION` | 기본 `v27.0`, `v1.0` |

서버에 한글 글꼴이 있어야 카드 이미지의 한글이 보입니다. Debian/Ubuntu에서는 다음 명령으로 설치합니다.

```bash
sudo apt-get install -y fonts-noto-cjk
```

### Meta 앱 준비

1. [Meta for Developers](https://developers.facebook.com/)에서 앱을 만들고, **Instagram**(API setup with Instagram login)과 **Threads** 사용 사례를 추가합니다.
2. OAuth 리디렉트 URI를 등록합니다: `{PUBLIC_BASE_URL}/oauth/instagram/callback`, `{PUBLIC_BASE_URL}/oauth/threads/callback`
3. 권한
   - Instagram: `instagram_business_basic`, `instagram_business_content_publish`
   - Threads: `threads_basic`, `threads_content_publish`
4. 앱이 개발 모드인 동안에는 앱에 테스터로 등록된 계정만 연결할 수 있습니다. 다른 사람의 계정에 발행하려면 앱 검수(App Review)를 받아야 합니다.
5. Instagram은 비즈니스 또는 크리에이터(프로페셔널) 계정이어야 합니다. 24시간 동안 API로 올릴 수 있는 게시물 수에도 제한이 있습니다(캐러셀은 1개로 셈).

### WordPress

WordPress 5.6 이상에서 관리자 › 사용자 › 프로필 › **애플리케이션 비밀번호**를 만들고, CAT 설정 › 발행 채널 › WordPress 블로그 연결에 블로그 주소, 사용자 이름, 비밀번호를 입력합니다. 연결할 때 실제로 인증되는지 확인합니다. 블로그는 https여야 합니다.

## 아직 연동되지 않은 부분

- **메일 발송**: 메일함에 기록만 남깁니다. SMTP나 메일 API는 `Engine.deliver()`의 email 분기에 붙이면 됩니다.
- **이미지·영상 생성 모델**: 이미지 형식은 텍스트 카드를 렌더링하고, 생성 프롬프트만 만듭니다. 영상은 스토리보드와 대본만 만듭니다.
- **결제·여러 사용자**: 크레딧 충전은 데모 버튼입니다. 로그인은 관리자 비밀번호 하나뿐이고 워크스페이스도 하나입니다.
