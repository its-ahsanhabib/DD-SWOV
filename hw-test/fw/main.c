/*
 * SWO viewer hardware test firmware for STM32F722 (bare metal, no HAL).
 * Clock: HSI 16 MHz (reset default). SWO: 16 MHz / 8 = 2 Mbaud NRZ on PB3.
 *
 *  ITM port 0 : ANSI-coloured log text (100 ms)
 *  ITM port 1 : float32 sine   (1 kHz, SysTick)
 *  ITM port 2 : float32 cosine (1 kHz, SysTick)
 *  ITM port 3 : uint16 sawtooth (1 kHz, SysTick)
 *  DWT        : exception trace, PC sampling (~3.9 kHz), data trace comparator 0 on g_adcValue
 *  IRQs       : SysTick 1 kHz (lowest prio), TIM2 2 kHz (~40 us), TIM3 500 Hz (higher prio, preempts TIM2)
 */
#include <stdint.h>
#include <math.h>
#include "../../firmware/swo_trace.h" /* lossless ITM writes + ISR markers */

#define REG(a) (*(volatile uint32_t *)(a))

/* RCC / GPIO / TIM */
#define RCC_AHB1ENR REG(0x40023830)
#define RCC_APB1ENR REG(0x40023840)
#define GPIOB_MODER REG(0x40020400)
#define GPIOB_OSPEEDR REG(0x40020408)
#define GPIOB_AFRL REG(0x40020420)
#define TIM2_BASE 0x40000000u
#define TIM3_BASE 0x40000400u
#define TIM_CR1(b) REG((b) + 0x00)
#define TIM_DIER(b) REG((b) + 0x0C)
#define TIM_SR(b) REG((b) + 0x10)
#define TIM_EGR(b) REG((b) + 0x14)
#define TIM_PSC(b) REG((b) + 0x28)
#define TIM_ARR(b) REG((b) + 0x2C)

/* Core */
#define NVIC_ISER0 REG(0xE000E100)
#define NVIC_IPR(n) (*(volatile uint8_t *)(0xE000E400 + (n)))
#define SCB_SHPR3 REG(0xE000ED20)
#define SCB_CPACR REG(0xE000ED88)
#define SYST_CSR REG(0xE000E010)
#define SYST_RVR REG(0xE000E014)
#define SYST_CVR REG(0xE000E018)
#define DEMCR REG(0xE000EDFC)
#define DBGMCU_CR REG(0xE0042004)

/* Trace */
#define TPI_CSPSR REG(0xE0040004)
#define TPI_ACPR REG(0xE0040010)
#define TPI_SPPR REG(0xE00400F0)
#define TPI_FFCR REG(0xE0040304)
#define ITM_PORT8(n) (*(volatile uint8_t *)(0xE0000000 + 4 * (n)))
#define ITM_PORT16(n) (*(volatile uint16_t *)(0xE0000000 + 4 * (n)))
#define ITM_PORT32(n) (*(volatile uint32_t *)(0xE0000000 + 4 * (n)))
#define ITM_TER REG(0xE0000E00)
#define ITM_TPR REG(0xE0000E40)
#define ITM_TCR REG(0xE0000E80)
#define ITM_LAR REG(0xE0000FB0)
#define DWT_CTRL REG(0xE0001000)
#define DWT_CYCCNT REG(0xE0001004)
#define DWT_COMP0 REG(0xE0001020)
#define DWT_MASK0 REG(0xE0001024)
#define DWT_FUNCTION0 REG(0xE0001028)
#define DWT_LAR REG(0xE0001FB0)

#define HCLK 16000000u
#define SWO_BAUD 2000000u

volatile uint32_t g_adcValue;   /* watched by DWT comparator 0 (data trace) */
volatile uint32_t g_ticks;
volatile uint32_t g_tim2Count, g_tim3Count;
static volatile uint32_t sink;
static float fir_state[64], fir_coef[64];
static uint8_t crc_buf[256];
static int16_t sort_buf[48];

/* ---------------------------------------------------------------- ITM output */

static void itm_putc(char c) { swo_write(0, (uint8_t)c, 1); }
static void itm_puts(const char *s) { while (*s) itm_putc(*s++); }
static void itm_putu(uint32_t v, int width) {
  char b[11];
  int n = 0;
  do { b[n++] = (char)('0' + v % 10); v /= 10; } while (v);
  while (n < width) b[n++] = ' ';
  while (n) itm_putc(b[--n]);
}
static void itm_putfix(int32_t milli) { /* prints x.xxx */
  if (milli < 0) { itm_putc('-'); milli = -milli; }
  itm_putu((uint32_t)milli / 1000, 1);
  itm_putc('.');
  uint32_t f = (uint32_t)milli % 1000;
  itm_putc((char)('0' + f / 100)); itm_putc((char)('0' + f / 10 % 10)); itm_putc((char)('0' + f % 10));
}
static void itm_f32(int port, float v) {
  union { float f; uint32_t u; } c = { v };
  swo_write(port, c.u, 4);
}
static void itm_u16(int port, uint16_t v) { swo_write(port, v, 2); }

/* ---------------------------------------------------------------- trace setup */

static void trace_init(void) {
  DEMCR |= (1u << 24);               /* TRCENA */
  DBGMCU_CR |= 0x20u | 0x7u;         /* TRACE_IOEN, async; keep debug clocks in sleep/stop/standby */

  /* PB3 = TRACESWO (AF0), very high speed */
  RCC_AHB1ENR |= (1u << 1);
  (void)RCC_AHB1ENR;
  GPIOB_MODER = (GPIOB_MODER & ~(3u << 6)) | (2u << 6);
  GPIOB_OSPEEDR |= (3u << 6);
  GPIOB_AFRL &= ~(0xFu << 12);

  TPI_CSPSR = 1;                     /* 1-bit port */
  TPI_ACPR = HCLK / SWO_BAUD - 1;    /* 7 -> 2 Mbaud */
  TPI_SPPR = 2;                      /* NRZ / UART */
  TPI_FFCR = 0x100;                  /* formatter bypass */

  ITM_LAR = 0xC5ACCE55u;
  ITM_TCR = 0;
  ITM_TPR = 0;
  ITM_TER = 0x0Fu | (1u << SWO_TRACE_ISR_PORT); /* ports 0..3 + ISR markers */
  ITM_TCR = (1u << 16) | (1u << 3) | (1u << 2) | (1u << 1) | 1u; /* TraceBusID=1, DWTENA, SYNCENA, TSENA, ITMENA */

  DWT_LAR = 0xC5ACCE55u;             /* Cortex-M7 DWT has a software lock */
  /* Data trace: comparator 0 on g_adcValue, emit PC + data value on access */
  DWT_COMP0 = (uint32_t)&g_adcValue;
  DWT_MASK0 = 0;
  DWT_FUNCTION0 = (2u << 10) | 0x3u; /* DATAVSIZE=word, FUNCTION=PC+data value */

  DWT_CYCCNT = 0;
  /* No EXCTRCENA: interrupt timing comes from lossless SWO_ISR_ENTER/EXIT markers instead. */
  DWT_CTRL = (1u << 12)    /* PCSAMPLENA */
           | (1u << 10)    /* SYNCTAP = CYCCNT[24] (~1 s) */
           | (1u << 9)     /* CYCTAP = CYCCNT[10] */
           | (15u << 1)    /* POSTPRESET = 15 -> 16 MHz / (1024*16) = 977 Hz: measured 0 overflows at 2 Mbaud */
           | 1u;           /* CYCCNTENA */
}

/* ---------------------------------------------------------------- workloads (PC sampling targets) */

__attribute__((noinline)) float fir_filter_f32(float x) {
  for (int i = 63; i > 0; i--) fir_state[i] = fir_state[i - 1];
  fir_state[0] = x;
  float acc = 0.0f;
  for (int i = 0; i < 64; i++) acc += fir_state[i] * fir_coef[i];
  return acc;
}

__attribute__((noinline)) uint32_t crc32_soft(const uint8_t *p, int n) {
  uint32_t crc = 0xFFFFFFFFu;
  while (n--) {
    crc ^= *p++;
    for (int k = 0; k < 8; k++) crc = (crc >> 1) ^ (0xEDB88320u & -(crc & 1u));
  }
  return ~crc;
}

__attribute__((noinline)) void bubble_sort(int16_t *a, int n) {
  for (int i = 0; i < n - 1; i++)
    for (int j = 0; j < n - 1 - i; j++)
      if (a[j] > a[j + 1]) { int16_t t = a[j]; a[j] = a[j + 1]; a[j + 1] = t; }
}

__attribute__((noinline)) void busy_wait_us(uint32_t us) {
  uint32_t start = DWT_CYCCNT, cycles = us * (HCLK / 1000000u);
  while (DWT_CYCCNT - start < cycles) { }
}

/* ---------------------------------------------------------------- interrupts */

void SysTick_Handler(void) {
  static float phase;
  static uint16_t saw;
  SWO_ISR_ENTER();
  g_ticks++;
  phase += 2.0f * 3.14159265f * 5.0f / 1000.0f;   /* 5 Hz sine */
  if (phase > 2.0f * 3.14159265f) phase -= 2.0f * 3.14159265f;
  itm_f32(1, sinf(phase));
  itm_f32(2, 0.6f * cosf(phase * 0.4f));
  itm_u16(3, saw += 37);
  SWO_ISR_EXIT();
}

void TIM2_IRQHandler(void) {   /* 2 kHz "ADC processing" */
  SWO_ISR_ENTER();
  TIM_SR(TIM2_BASE) = 0;
  g_tim2Count++;
  if ((g_tim2Count & 1u) == 0) {
    uint32_t v = g_adcValue;       /* note: this read also emits a data trace packet */
    v = (v + 17u * (g_ticks & 63u) + 1200u) % 3300u;
    g_adcValue = v;               /* write -> DWT data trace (comparator 0) */
  }
  busy_wait_us(40);
  SWO_ISR_EXIT();
}

void TIM3_IRQHandler(void) {   /* 500 Hz, higher priority than TIM2 */
  SWO_ISR_ENTER();
  TIM_SR(TIM3_BASE) = 0;
  g_tim3Count++;
  busy_wait_us(6);
  SWO_ISR_EXIT();
}

static void timer_init(uint32_t base, uint32_t hz, int irq, uint8_t prio) {
  RCC_APB1ENR |= (base == TIM2_BASE) ? (1u << 0) : (1u << 1); /* TIM2EN / TIM3EN */
  (void)RCC_APB1ENR;                     /* read back: clock settles before register access */
  TIM_PSC(base) = 15;                   /* 16 MHz / 16 = 1 MHz */
  TIM_ARR(base) = 1000000u / hz - 1;
  TIM_EGR(base) = 1;
  TIM_SR(base) = 0;
  TIM_DIER(base) = 1;                    /* UIE */
  NVIC_IPR(irq) = prio;
  NVIC_ISER0 = (1u << irq);
  TIM_CR1(base) = 1;
}

/* ---------------------------------------------------------------- main */

static void log_line(uint32_t n, uint32_t loops) {
  uint32_t ms = g_ticks;
  itm_puts("[");
  itm_putu(ms / 1000, 5); itm_putc('.'); itm_putc((char)('0' + ms / 100 % 10)); itm_putc((char)('0' + ms / 10 % 10)); itm_putc((char)('0' + ms % 10));
  itm_puts("] #");
  itm_putu(n, 1);
  if (n % 25 == 24) itm_puts(" \x1b[1;31mERROR\x1b[0m simulated fault report, code=0x");
  else if (n % 10 == 9) itm_puts(" \x1b[33mWARN \x1b[0m main loop jitter high, loops/100ms=");
  else if (n % 5 == 4) itm_puts(" \x1b[36mDEBUG\x1b[0m tim2=");
  else itm_puts(" \x1b[32mINFO \x1b[0m adc=");

  if (n % 25 == 24) { itm_putu(0xBEEF, 1); }
  else if (n % 10 == 9) { itm_putu(loops, 1); }
  else if (n % 5 == 4) { itm_putu(g_tim2Count, 1); itm_puts(" tim3="); itm_putu(g_tim3Count, 1); }
  else {
    itm_putu(g_adcValue, 4);
    itm_puts(" mV  sin=");
    itm_putfix((int32_t)(sinf((float)(g_ticks % 200u) * (2.0f * 3.14159265f / 200.0f)) * 1000.0f)); /* 5 Hz, small arg */
    itm_puts(" \x1b[2mloops=");
    itm_putu(loops, 1);
    itm_puts("\x1b[0m");
  }
  itm_puts("\r\n");
}

int main(void) {
  trace_init();
  for (int i = 0; i < 64; i++) fir_coef[i] = 1.0f / 64.0f;
  for (int i = 0; i < 256; i++) crc_buf[i] = (uint8_t)(i * 7);

  SCB_SHPR3 = (SCB_SHPR3 & 0x00FFFFFFu) | (0xC0u << 24); /* SysTick lowest */
  SYST_RVR = HCLK / 1000u - 1;
  SYST_CVR = 0;
  SYST_CSR = 7;
  timer_init(TIM2_BASE, 2000, 28, 0x80);
  timer_init(TIM3_BASE, 500, 29, 0x40);

  itm_puts("\x1b[1;32m*** STM32F722 SWO viewer hardware test ***\x1b[0m\r\n");
  itm_puts("HCLK=16 MHz  SWO=2 Mbaud  ports: 0=text 1=sin 2=cos 3=saw\r\n");

  uint32_t n = 0, loops = 0, next = 100;
  for (;;) {
    sink += (uint32_t)fir_filter_f32((float)(loops & 255));
    if ((loops & 3u) == 0) sink += crc32_soft(crc_buf, 64);
    if ((loops & 7u) == 0) {
      for (int i = 0; i < 48; i++) sort_buf[i] = (int16_t)((i * 7919 + loops) & 0x3FF);
      bubble_sort(sort_buf, 48);
    }
    if ((loops & 15u) == 0) __asm volatile("wfi");
    loops++;
    if (g_ticks >= next) {
      next += 100;
      log_line(n++, loops);
      loops = 0;
    }
  }
}
