-- Двор: номер Kaspi и получатель перевода у магазина (раньше жили в старом бэкенде Rork)
ALTER TABLE "YardShop" ADD COLUMN "kaspi" TEXT;
ALTER TABLE "YardShop" ADD COLUMN "payeeName" TEXT;
ALTER TABLE "YardShop" ADD COLUMN "payeeSurname" TEXT;
