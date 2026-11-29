-- 009_payment_receipt_number.sql
-- إضافة رقم الوصل اليدوي لجدول المدفوعات
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS receipt_number text;
