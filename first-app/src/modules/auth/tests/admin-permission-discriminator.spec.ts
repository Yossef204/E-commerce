import { Types } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { RolesEnum } from '../../../common/enums/roles';
import { GenderEnum } from '../../../common/enums/gender';
import {
  Permission,
  getDefaultPermissionsForRole,
  DEFAULT_ADMIN_PERMISSIONS,
  DEFAULT_SELLER_PERMISSIONS,
  DEFAULT_COMPANY_ADMIN_PERMISSIONS,
} from '../../../common/enums/permissions.enum';
import { AuthService } from '../auth.service';
import * as bcrypt from 'bcrypt';

describe('Admin Role Unification, Discriminator Keys & Permission Hydration Verification', () => {
  describe('1. Role Enums & Discriminator Constants', () => {
    it('should verify all 4 discriminator role keys match database values', () => {
      expect(RolesEnum.ADMIN).toBe('admin');
      expect(RolesEnum.SUPER_ADMIN).toBe('super_admin');
      expect(RolesEnum.SELLER).toBe('seller');
      expect(RolesEnum.COMPANY_ADMIN).toBe('company_admin');
      expect(RolesEnum.CUSTOMER).toBe('customer');
    });

    it('should verify GenderEnum string values for schemas and forms', () => {
      expect(GenderEnum.male).toBe('male');
      expect(GenderEnum.female).toBe('female');
    });
  });

  describe('2. getDefaultPermissionsForRole Resolution', () => {
    it('should return full default admin permissions for role "admin"', () => {
      const perms = getDefaultPermissionsForRole('admin');
      expect(perms).toBeDefined();
      expect(Array.isArray(perms)).toBe(true);
      expect(perms.length).toBeGreaterThan(30);

      // Verify key admin permissions are present
      expect(perms).toContain(Permission.VERIFICATION_DOCUMENT_REVIEW);
      expect(perms).toContain(Permission.VERIFICATION_DOCUMENT_READ);
      expect(perms).toContain(Permission.PLATFORM_SUPER_ADMIN);
      expect(perms).toContain(Permission.CATEGORY_MANAGE);
      expect(perms).toContain(Permission.BRAND_MANAGE);
      expect(perms).toContain(Permission.USER_MANAGE);
      expect(perms).toEqual(DEFAULT_ADMIN_PERMISSIONS);
    });

    it('should return full default admin permissions for RolesEnum.ADMIN', () => {
      const perms = getDefaultPermissionsForRole(RolesEnum.ADMIN);
      expect(perms).toEqual(DEFAULT_ADMIN_PERMISSIONS);
      expect(perms).toContain(Permission.VERIFICATION_DOCUMENT_REVIEW);
    });

    it('should return full default admin permissions for legacy "super_admin" alias', () => {
      const perms = getDefaultPermissionsForRole('super_admin');
      expect(perms).toEqual(DEFAULT_ADMIN_PERMISSIONS);
      expect(perms).toContain(Permission.VERIFICATION_DOCUMENT_REVIEW);
    });

    it('should ensure seller default permissions include verification document upload and read', () => {
      const perms = getDefaultPermissionsForRole(RolesEnum.SELLER);
      expect(perms).toContain(Permission.VERIFICATION_DOCUMENT_UPLOAD);
      expect(perms).toContain(Permission.VERIFICATION_DOCUMENT_READ);
      expect(perms).not.toContain(Permission.VERIFICATION_DOCUMENT_REVIEW);
    });

    it('should ensure company_admin default permissions include verification document upload and read', () => {
      const perms = getDefaultPermissionsForRole(RolesEnum.COMPANY_ADMIN);
      expect(perms).toContain(Permission.VERIFICATION_DOCUMENT_UPLOAD);
      expect(perms).toContain(Permission.VERIFICATION_DOCUMENT_READ);
      expect(perms).not.toContain(Permission.VERIFICATION_DOCUMENT_REVIEW);
    });
  });

  describe('3. AuthService.login() Hydration for role: "admin"', () => {
    let authService: AuthService;
    let jwtService: JwtService;
    let mockUserRepo: any;
    let mockCustomerRepo: any;
    let mockSessionRepo: any;
    let mockPermissionRepo: any;
    let mockSellingEntityRepo: any;
    let mockMailService: any;
    let mockCacheManager: any;
    let mockConfigService: any;
    const mockAdminId = new Types.ObjectId();

    beforeEach(async () => {
      jwtService = new JwtService({
        secret: 'test_admin_jwt_secret_123',
        signOptions: { expiresIn: '15m' },
      });

      const hashedPassword = await bcrypt.hash('AdminPassword123!', 10);

      mockUserRepo = {
        getOne: jest.fn().mockResolvedValue({
          _id: mockAdminId,
          email: 'admin@platform.com',
          password: hashedPassword,
          role: 'admin',
          status: 'ACTIVE',
          tokenVersion: 1,
        }),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      };

      mockCustomerRepo = {
        getOne: jest.fn().mockResolvedValue(null),
      };

      mockSessionRepo = {
        create: jest.fn().mockImplementation((data) => ({
          _id: new Types.ObjectId(),
          ...data,
        })),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      };

      // No custom permissions stored in DB; must fall back to defaults
      mockPermissionRepo = {
        getOne: jest.fn().mockResolvedValue(null),
        upsertUserPermissions: jest.fn().mockResolvedValue(true),
      };

      mockSellingEntityRepo = {
        getOne: jest.fn().mockResolvedValue(null),
      };

      mockMailService = {
        send: jest.fn().mockResolvedValue(true),
      };

      mockCacheManager = {
        get: jest.fn().mockResolvedValue('1'),
        set: jest.fn().mockResolvedValue(true),
      };

      mockConfigService = {
        get: jest.fn((key: string) => {
          if (key === 'JWT_SECRET' || key === 'jwt.accessSecret') return 'test_admin_jwt_secret_123';
          return null;
        }),
      };

      authService = new AuthService(
        mockUserRepo,
        mockCustomerRepo,
        mockSessionRepo,
        jwtService,
        mockMailService,
        mockConfigService,
        mockPermissionRepo,
        mockSellingEntityRepo,
        mockCacheManager,
      );
    });

    it('should return populated permissions array when logging in with role: "admin"', async () => {
      const loginResult = await authService.login({
        email: 'admin@platform.com',
        password: 'AdminPassword123!',
      });

      expect(loginResult).toBeDefined();
      expect(loginResult.data).toBeDefined();
      expect(loginResult.data.user.role).toBe('admin');

      const permissions = loginResult.data.user.permissions;
      expect(Array.isArray(permissions)).toBe(true);
      expect(permissions.length).toBeGreaterThan(30);

      // Crucial: Must NOT be empty []
      expect(permissions).not.toEqual([]);

      // Must contain admin permissions including document review
      expect(permissions).toContain(Permission.VERIFICATION_DOCUMENT_REVIEW);
      expect(permissions).toContain(Permission.VERIFICATION_DOCUMENT_READ);
      expect(permissions).toContain(Permission.PLATFORM_SUPER_ADMIN);

      // Verify JWT claims also contain the populated permissions
      const decoded: any = jwtService.decode(loginResult.data.accessToken);
      expect(decoded.role).toBe('admin');
      expect(decoded.permissions).toEqual(permissions);
    });
  });
});
